/** list_issues and list_prs: one GitHub search each, paged with GitHub's own cursor. */
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import * as Result from "effect/Result"
import { type Listed, searchIssues } from "../github/issues.ts"
import { type Repo, slug } from "../github/repo.ts"
import { renderPage, SEARCH_LIMIT } from "../paging.ts"
import { MAX_PER_PAGE } from "../spec.ts"
import { defineAction, keyOf, perPageOf, reply, startOf, day, who } from "./action.ts"

export type ListKind = "Issue" | "PullRequest"

export type State = "open" | "closed" | "all"

export interface ListRequest {
  readonly of: ListKind
  readonly state: State
  readonly query: string | undefined
  readonly perPage: number
}

/** Qualifiers the tool sets itself; repeating them in `query` would contradict the call. */
const RESERVED = /(?:^|\s)-?(repo|org|user|sort|is:(?:issue|pr|pull-request|open|closed))(?::|\b)/i

/** The GitHub search a list request runs, newest activity first. */
export const searchOf = (request: ListRequest, repo: Repo): string => {
  const parts = [`repo:${slug(repo)}`, request.of === "Issue" ? "is:issue" : "is:pr"]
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

const REVIEW: Readonly<Record<string, string>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes requested",
  REVIEW_REQUIRED: "review required"
}

export const itemLine = (item: Listed): string => {
  const parts = [`#${item.number} ${item.title}`, who(item.author)]
  if (item.state !== "open") parts.push(item.state)
  if (item.isDraft) parts.push("draft")
  if (item.review !== undefined) parts.push(REVIEW[item.review] ?? item.review.toLowerCase())
  parts.push(`updated ${day(item.updatedAt)}`)
  if (item.comments > 0) parts.push(item.comments === 1 ? "1 comment" : `${item.comments} comments`)
  if (item.labels.length > 0) parts.push(item.labels.join(", "))
  return `- ${parts.join(" · ")}`
}

const NOUN: { readonly [K in ListKind]: string } = { Issue: "issues", PullRequest: "pull requests" }

export const listAction = (of: ListKind) =>
  defineAction<ListRequest>({
    parse: (params) => {
      const query = params.query?.trim()
      const reserved = query === undefined ? null : RESERVED.exec(query)
      if (reserved !== null) {
        return Result.fail(
          `query must not set ${reserved[1]}: the tool sets repo:, is:issue/is:pr, is:open/is:closed (use state) and sort: itself. Remove it from query.`
        )
      }
      return Result.succeed({ of, state: params.state ?? "open", query: query === "" ? undefined : query, perPage: perPageOf(params) })
    },
    run: Effect.fn("github.list")(function*(request, call) {
      const search = searchOf(request, call.repo)
      const key = keyOf(call, search)
      const position = yield* startOf(call, key)
      yield* Effect.annotateCurrentSpan({ "github.search": search, "github.shown": position.shown })
      const page = yield* searchIssues(call.action, search, Math.min(MAX_PER_PAGE, position.skip + request.perPage), position.after)
      const what = `${request.state === "all" ? "" : `${request.state} `}${NOUN[request.of]} in ${slug(call.repo)}`
      const out = renderPage({
        key,
        perPage: request.perPage,
        position,
        source: { kind: "Cursor", next: page.next },
        total: page.total,
        reachable: SEARCH_LIMIT,
        items: page.items,
        header: (range) => [`# ${what}: ${page.total}`, `${range} · search: \`${search}\``],
        line: itemLine,
        empty: `No ${what} match \`${search}\`.`
      })
      return reply(out.text, { repo: slug(call.repo), search, total: out.total, shown: out.shown, cursor: out.cursor })
    })
  })
