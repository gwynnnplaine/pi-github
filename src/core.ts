/**
 * The pure half of the github tool: parse a call into a `Request`, build the
 * GitHub search for it, carry paging state in an opaque cursor, decode what
 * GitHub returns, and render a reply. No I/O; program.ts runs it.
 */
import { DEFAULT_MAX_BYTES, formatSize } from "@earendil-works/pi-coding-agent"
import * as Data from "effect/Data"
import { absurd } from "effect/Function"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { DEFAULT_PER_PAGE, type GithubParams, MAX_PER_PAGE } from "./spec.ts"

/** GitHub search stops at this many results, whatever the total. */
export const SEARCH_LIMIT = 1000

export interface Repo {
  readonly owner: string
  readonly name: string
}

export type ListKind = "Issue" | "PullRequest"

export type State = "open" | "closed" | "all"

/**
 * Where a page starts: GitHub's cursor (`undefined` for the first page), how
 * many results after it a previous reply already showed (`skip`), and how many
 * results came before this page in all (`shown`, for "21–40 of 279").
 */
export interface Position {
  readonly after: string | undefined
  readonly skip: number
  readonly shown: number
}

/** A cursor as the model passes it back: a position bound to the search it came from. */
export interface Cursor extends Position {
  readonly search: string
}

export interface ListRequest {
  readonly kind: "List"
  readonly of: ListKind
  /** `undefined`: the repository of the working directory. */
  readonly repo: Repo | undefined
  readonly state: State
  readonly query: string | undefined
  readonly perPage: number
  readonly cursor: Cursor | undefined
}

export type Request = ListRequest

export class InvalidRequest extends Data.TaggedError("InvalidRequest")<{
  readonly action: GithubParams["action"]
  readonly reason: string
}> {
  override get message() {
    return `github ${this.action}: ${this.reason}`
  }
}

/** Qualifiers the tool sets itself; repeating them in `query` would contradict the call. */
const RESERVED = /(?:^|\s)-?(repo|org|user|sort|is:(?:issue|pr|pull-request|open|closed))(?::|\b)/i

const KIND_OF_ACTION: { readonly [A in GithubParams["action"]]: ListKind } = {
  list_issues: "Issue",
  list_prs: "PullRequest"
}

export const parseRequest = (params: GithubParams): Result.Result<Request, InvalidRequest> => {
  const { action } = params
  const invalid = (reason: string) => Result.fail(new InvalidRequest({ action, reason }))
  if ((params.owner === undefined) !== (params.repo === undefined)) {
    return invalid("pass owner and repo together, or neither to use the working directory's repository.")
  }
  const query = params.query?.trim()
  const reserved = query === undefined ? null : RESERVED.exec(query)
  if (reserved !== null) {
    return invalid(
      `query must not set ${reserved[1]}: the tool sets repo:, is:issue/is:pr, is:open/is:closed (use state) and sort: itself. Remove it from query.`
    )
  }
  const cursor = params.cursor === undefined ? Result.succeed(undefined) : decodeCursor(params.cursor)
  if (Result.isFailure(cursor)) return invalid(cursor.failure)
  return Result.succeed({
    kind: "List",
    of: KIND_OF_ACTION[action],
    repo: params.owner === undefined || params.repo === undefined ? undefined : { owner: params.owner, name: params.repo },
    state: params.state ?? "open",
    query: query === "" ? undefined : query,
    perPage: params.perPage ?? DEFAULT_PER_PAGE,
    cursor: cursor.success
  })
}

/** The GitHub search a list request runs, newest activity first. */
export const searchOf = (request: ListRequest, repo: Repo): string => {
  const parts = [`repo:${repo.owner}/${repo.name}`, request.of === "Issue" ? "is:issue" : "is:pr"]
  switch (request.state) {
    case "open":
    case "closed":
      parts.push(`is:${request.state}`)
      break
    case "all":
      break
    default:
      return absurd(request.state)
  }
  parts.push("sort:updated-desc")
  if (request.query !== undefined) parts.push(request.query)
  return parts.join(" ")
}

const CursorJson = Schema.fromJsonString(Schema.Struct({
  v: Schema.Literal(1),
  search: Schema.String,
  after: Schema.NullOr(Schema.String),
  skip: Schema.Int,
  shown: Schema.Int
}))
const decodeCursorJson = Schema.decodeUnknownResult(CursorJson)

/** An opaque cursor: base64url JSON, so the model copies it whole and never edits it. */
export const encodeCursor = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify({ v: 1, search: cursor.search, after: cursor.after ?? null, skip: cursor.skip, shown: cursor.shown }))
    .toString("base64url")

export const decodeCursor = (text: string): Result.Result<Cursor, string> =>
  Result.match(decodeCursorJson(Buffer.from(text, "base64url").toString("utf8")), {
    onFailure: () => Result.fail("cursor is not one this tool printed. Pass the cursor from the previous reply unchanged, or leave it out for the first page."),
    onSuccess: (json) =>
      json.skip < 0 || json.shown < 0
        ? Result.fail("cursor is not one this tool printed. Pass the cursor from the previous reply unchanged.")
        : Result.succeed({ search: json.search, after: json.after ?? undefined, skip: json.skip, shown: json.shown })
  })

/** Where the request's page starts, checking its cursor came from this same search. */
export const positionOf = (request: ListRequest, search: string): Result.Result<Position, string> => {
  const { cursor } = request
  if (cursor === undefined) return Result.succeed({ after: undefined, skip: 0, shown: 0 })
  if (cursor.search !== search) {
    return Result.fail(
      `the cursor belongs to the search \`${cursor.search}\`, not \`${search}\`. Repeat the call with the same repository, state and query, or leave cursor out to start over.`
    )
  }
  return Result.succeed(cursor)
}

/** How many results to ask GitHub for: the ones a previous reply showed, then a page, within GitHub's limit. */
export const fetchSize = (position: Position, perPage: number): number => Math.min(MAX_PER_PAGE, position.skip + perPage)

export interface Item {
  readonly number: number
  readonly title: string
  readonly state: string
  readonly updatedAt: string
  readonly author: string | undefined
  readonly comments: number
  readonly labels: ReadonlyArray<string>
  readonly isDraft: boolean
  readonly review: string | undefined
}

/** One page of search results, as GitHub returned it. */
export interface SearchPage {
  readonly total: number
  readonly items: ReadonlyArray<Item>
  /** GitHub's cursor after the last item; `undefined` when GitHub has no next page. */
  readonly next: string | undefined
}

/** The fields both node kinds share; `isDraft` and `reviewDecision` only exist on pull requests. */
const NODE_FIELDS = "number title state updatedAt author { login } comments { totalCount } labels(first: 10) { nodes { name } }"

/** The GraphQL search; `$q` is the search, `$n` the page size, `$after` GitHub's cursor. */
export const SEARCH_QUERY = `query($q: String!, $n: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $n, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on Issue { ${NODE_FIELDS} }
      ... on PullRequest { ${NODE_FIELDS} isDraft reviewDecision }
    }
  }
}`

const Node = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  comments: Schema.Struct({ totalCount: Schema.Int }),
  labels: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ name: Schema.String })) }),
  isDraft: Schema.optional(Schema.Boolean),
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String))
})

const SearchResponse = Schema.fromJsonString(Schema.Struct({
  data: Schema.Struct({
    search: Schema.Struct({
      issueCount: Schema.Int,
      pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
      nodes: Schema.Array(Node)
    })
  })
}))
const decodeSearchResponse = Schema.decodeUnknownResult(SearchResponse)

export const searchPageOf = (stdout: string): Result.Result<SearchPage, string> =>
  Result.match(decodeSearchResponse(stdout), {
    onFailure: (error) => Result.fail(String(error)),
    onSuccess: ({ data: { search } }) =>
      Result.succeed({
        total: search.issueCount,
        next: search.pageInfo.hasNextPage ? search.pageInfo.endCursor ?? undefined : undefined,
        items: search.nodes.map((node) => ({
          number: node.number,
          title: node.title,
          state: node.state.toLowerCase(),
          updatedAt: node.updatedAt,
          author: node.author?.login,
          comments: node.comments.totalCount,
          labels: node.labels.nodes.map((label) => label.name),
          isDraft: node.isDraft ?? false,
          review: node.reviewDecision ?? undefined
        }))
      })
  })

const REVIEW: Readonly<Record<string, string>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes requested",
  REVIEW_REQUIRED: "review required"
}

export const itemLine = (item: Item): string => {
  const parts = [`#${item.number} ${item.title}`, item.author === undefined ? "@ghost" : `@${item.author}`]
  if (item.state !== "open") parts.push(item.state)
  if (item.isDraft) parts.push("draft")
  if (item.review !== undefined) parts.push(REVIEW[item.review] ?? item.review.toLowerCase())
  parts.push(`updated ${item.updatedAt.slice(0, 10)}`)
  if (item.comments > 0) parts.push(item.comments === 1 ? "1 comment" : `${item.comments} comments`)
  if (item.labels.length > 0) parts.push(item.labels.join(", "))
  return `- ${parts.join(" · ")}`
}

export interface ListReply {
  readonly text: string
  /** The cursor for the next page; `undefined` on the last page. */
  readonly cursor: string | undefined
  readonly shown: number
  readonly total: number
}

const NOUN: { readonly [K in ListKind]: string } = { Issue: "issues", PullRequest: "pull requests" }

/**
 * The reply for one page. Drops the results a previous reply showed, then
 * whole items from the end until the text fits Pi's 50 KB output limit; the
 * cursor then points at the first dropped item, so no result is ever skipped.
 */
export const renderList = (
  request: ListRequest,
  repo: Repo,
  search: string,
  position: Position,
  page: SearchPage,
  maxBytes: number = DEFAULT_MAX_BYTES
): ListReply => {
  const fresh = page.items.slice(position.skip, position.skip + request.perPage)
  const what = `${request.state === "all" ? "" : `${request.state} `}${NOUN[request.of]} in ${repo.owner}/${repo.name}`
  if (fresh.length === 0) {
    const text = position.shown === 0
      ? `No ${what} match \`${search}\`.`
      : `No more ${what}: all ${position.shown} were shown. Search: \`${search}\`.`
    return { text, cursor: undefined, shown: 0, total: page.total }
  }

  const reachable = Math.min(page.total, SEARCH_LIMIT)
  const build = (items: ReadonlyArray<Item>, cursor: string | undefined, cut: number): string => {
    const first = position.shown + 1
    const last = position.shown + items.length
    const lines = [`# ${what}: ${page.total}`, `${first}–${last} of ${page.total} · search: \`${search}\``, "", ...items.map(itemLine), ""]
    if (cut > 0) lines.push(`${cut} more on this page were left for the next one, to stay under Pi's ${formatSize(maxBytes)} output limit.`)
    if (cursor !== undefined) {
      lines.push(`Next page: cursor "${cursor}"`)
    } else if (page.total > reachable && last >= reachable) {
      lines.push(
        `Last page GitHub search returns: it stops at the first ${SEARCH_LIMIT} of ${page.total}. Narrow the query (label:, author:, created:<date) to reach the rest.`
      )
    } else {
      lines.push("Last page.")
    }
    return lines.join("\n")
  }

  const cursorAfter = (count: number): string | undefined => {
    const consumed = position.skip + count
    const leftOnThisFetch = consumed < page.items.length
    if (!leftOnThisFetch && page.next === undefined) return undefined
    const next: Cursor = leftOnThisFetch
      ? { search, after: position.after, skip: consumed, shown: position.shown + count }
      : { search, after: page.next, skip: 0, shown: position.shown + count }
    return encodeCursor(next)
  }

  for (let count = fresh.length; count > 1; count--) {
    const text = build(fresh.slice(0, count), cursorAfter(count), fresh.length - count)
    if (Buffer.byteLength(text) <= maxBytes) {
      return { text, cursor: cursorAfter(count), shown: count, total: page.total }
    }
  }
  return {
    text: build(fresh.slice(0, 1), cursorAfter(1), fresh.length - 1),
    cursor: cursorAfter(1),
    shown: 1,
    total: page.total
  }
}
