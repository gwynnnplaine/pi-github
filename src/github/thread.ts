/**
 * A thread: the opening post of an issue, PR or discussion and every comment,
 * review, review comment and reply on it, oldest first.
 */
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import * as Schema from "effect/Schema"
import type { EntryKind } from "../spec.ts"
import { type Gh, GhFailed, graphql, restAll, restGet, type UnexpectedResponse } from "./gh.ts"
import { placeOf } from "./place.ts"
import type { Repo } from "./repo.ts"

export type Entity = "issue" | "pr" | "discussion"

export interface Entry {
  readonly kind: EntryKind
  /** `undefined`: a deleted account ("ghost"). */
  readonly author: string | undefined
  readonly createdAt: string
  readonly url: string | undefined
  readonly body: string
  /** review: its state (approved, changes_requested, commented, dismissed). */
  readonly reviewState?: string
  /** review_comment: the file and line it is on. */
  readonly location?: string
}

export interface Thread {
  readonly entity: Entity
  readonly number: number
  readonly title: string
  readonly state: string
  readonly url: string
  /** Oldest first; the first is the opening post. */
  readonly entries: ReadonlyArray<Entry>
}

/** Discussions read at most this many comment pages and reply pages per comment, 100 each. */
const MAX_DISCUSSION_PAGES = 50

const User = Schema.NullOr(Schema.Struct({ login: Schema.String }))
const Body = Schema.NullOr(Schema.String)

const Issue = Schema.Struct({
  title: Schema.String,
  state: Schema.String,
  html_url: Schema.String,
  user: User,
  created_at: Schema.String,
  body: Schema.optional(Body),
  pull_request: Schema.optional(Schema.Unknown)
})

const Comment = Schema.Struct({ user: User, created_at: Schema.String, html_url: Schema.String, body: Schema.optional(Body) })

const Review = Schema.Struct({
  user: User,
  state: Schema.String,
  submitted_at: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.String,
  body: Schema.optional(Body)
})

const ReviewComment = Schema.Struct({
  user: User,
  created_at: Schema.String,
  html_url: Schema.String,
  body: Schema.optional(Body),
  path: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Int)),
  start_line: Schema.optional(Schema.NullOr(Schema.Int)),
  original_line: Schema.optional(Schema.NullOr(Schema.Int)),
  original_start_line: Schema.optional(Schema.NullOr(Schema.Int)),
  side: Schema.optional(Schema.NullOr(Schema.Literals(["LEFT", "RIGHT"])))
})

const text = (body: string | null | undefined): string => (body ?? "").trim()

const byTime = (entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
  entries.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))

/** What `number` is: a PR or issue by the issues API, else a discussion when that 404s. */
export const entityOf = (repo: Repo, number: number) =>
  restGet("entity", `/repos/${repo.owner}/${repo.name}/issues/${number}`, Issue).pipe(
    Effect.map((issue): Entity => (issue.pull_request === undefined ? "issue" : "pr")),
    Effect.catchIf((e) => e instanceof GhFailed && e.isNotFound, () => Effect.succeed<Entity>("discussion"))
  )

const issueThread = Effect.fn("github.thread.issue")(function*(repo: Repo, number: number) {
  const base = `/repos/${repo.owner}/${repo.name}`
  const [issue, comments] = yield* Effect.all([
    restGet("format", `${base}/issues/${number}`, Issue),
    restAll("format", `${base}/issues/${number}/comments`, Comment)
  ], { concurrency: 2 })
  const entries: ReadonlyArray<Entry> = [
    { kind: "issue", author: issue.user?.login, createdAt: issue.created_at, url: issue.html_url, body: text(issue.body) },
    ...comments.map((c): Entry => ({ kind: "issue_comment", author: c.user?.login, createdAt: c.created_at, url: c.html_url, body: text(c.body) }))
  ]
  return { entity: "issue", number, title: issue.title, state: issue.state, url: issue.html_url, entries: byTime(entries) } satisfies Thread
})

const prThread = Effect.fn("github.thread.pr")(function*(repo: Repo, number: number) {
  const base = `/repos/${repo.owner}/${repo.name}`
  const [pr, comments, reviews, reviewComments] = yield* Effect.all([
    restGet("format", `${base}/issues/${number}`, Issue),
    restAll("format", `${base}/issues/${number}/comments`, Comment),
    restAll("format", `${base}/pulls/${number}/reviews`, Review),
    restAll("format", `${base}/pulls/${number}/comments`, ReviewComment)
  ], { concurrency: 4 })
  const entries: ReadonlyArray<Entry> = [
    { kind: "pull_request", author: pr.user?.login, createdAt: pr.created_at, url: pr.html_url, body: text(pr.body) },
    ...comments.map((c): Entry => ({ kind: "issue_comment", author: c.user?.login, createdAt: c.created_at, url: c.html_url, body: text(c.body) })),
    ...reviews
      .filter((r) => r.state !== "PENDING")
      .map((r): Entry => ({
        kind: "review",
        author: r.user?.login,
        createdAt: r.submitted_at ?? "",
        url: r.html_url,
        body: text(r.body),
        reviewState: r.state.toLowerCase()
      })),
    ...reviewComments.map((c): Entry => ({
      kind: "review_comment",
      author: c.user?.login,
      createdAt: c.created_at,
      url: c.html_url,
      body: text(c.body),
      location: placeOf({
        path: c.path,
        line: c.line ?? undefined,
        startLine: c.start_line ?? undefined,
        originalLine: c.original_line ?? undefined,
        originalStartLine: c.original_start_line ?? undefined,
        side: c.side ?? undefined
      })
    }))
  ]
  return { entity: "pr", number, title: pr.title, state: pr.state, url: pr.html_url, entries: byTime(entries) } satisfies Thread
})

const PageInfo = Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) })
const Post = Schema.Struct({ createdAt: Schema.String, body: Schema.String, url: Schema.String, author: User })
const Replies = Schema.Struct({ pageInfo: PageInfo, nodes: Schema.Array(Post) })

const DISCUSSION_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    discussion(number: $number) {
      title url closed createdAt body author { login }
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id createdAt body url author { login } replies(first: 100) { pageInfo { hasNextPage endCursor } nodes { createdAt body url author { login } } } }
      }
    }
  }
}`

const DiscussionPage = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({
      discussion: Schema.NullOr(Schema.Struct({
        title: Schema.String,
        url: Schema.String,
        closed: Schema.Boolean,
        createdAt: Schema.String,
        body: Schema.String,
        author: User,
        comments: Schema.Struct({
          pageInfo: PageInfo,
          nodes: Schema.Array(Schema.Struct({ ...Post.fields, id: Schema.String, replies: Replies }))
        })
      }))
    }))
  })
})

const REPLIES_QUERY = `query($id: ID!, $after: String) {
  node(id: $id) { ... on DiscussionComment { replies(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { createdAt body url author { login } } } } }
}`

const RepliesPage = Schema.Struct({ data: Schema.Struct({ node: Schema.NullOr(Schema.Struct({ replies: Replies })) }) })

const reply = (p: typeof Post.Type): Entry => ({ kind: "discussion_reply", author: p.author?.login, createdAt: p.createdAt, url: p.url, body: text(p.body) })

/** The replies after the first 100 on one comment. */
const moreReplies = Effect.fn("github.thread.replies")(function*(id: string, first: typeof Replies.Type) {
  const out: Array<Entry> = []
  let pages = first.pageInfo
  for (let page = 0; pages.hasNextPage && pages.endCursor !== null && page < MAX_DISCUSSION_PAGES; page++) {
    const next = yield* graphql("format", REPLIES_QUERY, { id, after: pages.endCursor }, RepliesPage)
    if (next.data.node === null) break
    out.push(...next.data.node.replies.nodes.map(reply))
    pages = next.data.node.replies.pageInfo
  }
  return out
})

/** A missing discussion: GraphQL answers `null` rather than an error. */
export class NoSuchThread extends Data.TaggedError("NoSuchThread")<{ readonly repo: string; readonly number: number }> {
  override get message() {
    return `github: ${this.repo} has no issue, pull request or discussion #${this.number}. Check the number, and owner and repo.`
  }
}

const discussionThread = Effect.fn("github.thread.discussion")(function*(repo: Repo, number: number) {
  const entries: Array<Entry> = []
  let head: { title: string; url: string; isClosed: boolean } | undefined
  let after: string | undefined
  for (let page = 0; page < MAX_DISCUSSION_PAGES; page++) {
    const answer = yield* graphql("format", DISCUSSION_QUERY, { owner: repo.owner, repo: repo.name, number, after }, DiscussionPage)
    const discussion = answer.data.repository?.discussion
    if (discussion === null || discussion === undefined) return yield* new NoSuchThread({ repo: `${repo.owner}/${repo.name}`, number })
    if (head === undefined) {
      head = { title: discussion.title, url: discussion.url, isClosed: discussion.closed }
      entries.push({ kind: "discussion", author: discussion.author?.login, createdAt: discussion.createdAt, url: discussion.url, body: text(discussion.body) })
    }
    for (const comment of discussion.comments.nodes) {
      entries.push({ kind: "discussion_comment", author: comment.author?.login, createdAt: comment.createdAt, url: comment.url, body: text(comment.body) })
      entries.push(...comment.replies.nodes.map(reply))
      entries.push(...(yield* moreReplies(comment.id, comment.replies)))
    }
    const pages = discussion.comments.pageInfo
    if (!pages.hasNextPage || pages.endCursor === null) break
    after = pages.endCursor
  }
  if (head === undefined) return yield* new NoSuchThread({ repo: `${repo.owner}/${repo.name}`, number })
  return {
    entity: "discussion",
    number,
    title: head.title,
    state: head.isClosed ? "closed" : "open",
    url: head.url,
    entries: byTime(entries)
  } satisfies Thread
})

export type ThreadError = GhFailed | UnexpectedResponse | NoSuchThread

export const fetchThread = (repo: Repo, entity: Entity, number: number): Effect.Effect<Thread, ThreadError, Gh> => {
  switch (entity) {
    case "issue":
      return issueThread(repo, number)
    case "pr":
      return prThread(repo, number)
    case "discussion":
      return discussionThread(repo, number)
    default:
      return absurd(entity)
  }
}
