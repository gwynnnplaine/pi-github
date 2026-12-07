/** list_review_comments: comments on a PR's diff, grouped by file and thread, with filters. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchReviewComments, type ReviewComment } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { clip, renderPage } from "../../paging.ts"
import { day, defineAction, keyOf, parseTarget, parseTime, perPageOf, reply, requirePull, startOf, type Target, who } from "../action.ts"

const MAX_BODY_BYTES = 8 * 1024

interface ReviewCommentsRequest extends Target {
  readonly perPage: number
  readonly author: string | undefined
  readonly path: string | undefined
  readonly since: number | undefined
  readonly until: number | undefined
}

/** Comments ordered by file, then review thread (a root and its replies together), then time. */
export const threadOrder = (comments: ReadonlyArray<ReviewComment>): ReadonlyArray<ReviewComment> => {
  const byId = new Map(comments.map((c) => [c.id, c]))
  const rootOf = (c: ReviewComment): number => {
    let at = c
    for (let hops = 0; at.replyTo !== undefined && hops < 100; hops++) {
      const parent = byId.get(at.replyTo)
      if (parent === undefined) break
      at = parent
    }
    return at.id
  }
  return comments.toSorted((a, b) =>
    a.path.localeCompare(b.path) || rootOf(a) - rootOf(b) || a.createdAt.localeCompare(b.createdAt))
}

export default defineAction<ReviewCommentsRequest>({
  parse: (params) => {
    const target = parseTarget(params)
    const since = parseTime("since", params.since)
    const until = parseTime("until", params.until)
    if (Result.isFailure(target)) return Result.fail(target.failure)
    if (Result.isFailure(since)) return Result.fail(since.failure)
    if (Result.isFailure(until)) return Result.fail(until.failure)
    return Result.succeed({
      ...target.success,
      perPage: perPageOf(params),
      author: params.author?.replace(/^@/, "").toLowerCase(),
      path: params.path === undefined || params.path.trim() === "" ? undefined : params.path.trim().replace(/^\//, ""),
      since: since.success,
      until: until.success
    })
  },
  run: Effect.fn("github.list_review_comments")(function*(request, call) {
    yield* requirePull(call, request)
    const all = yield* fetchReviewComments(call.action, call.repo, request.id)
    const comments = threadOrder(all.filter((c) => {
      const at = Date.parse(c.createdAt)
      if (request.author !== undefined && c.author?.toLowerCase() !== request.author) return false
      if (request.path !== undefined && c.path !== request.path) return false
      if (request.since !== undefined && !(at >= request.since)) return false
      if (request.until !== undefined && !(at <= request.until)) return false
      return true
    }))
    const key = keyOf(call, `#${request.id}`, request.author, request.path, call.params.since, call.params.until)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: comments.length,
      items: comments.slice(position.shown, position.shown + request.perPage),
      header: (range) => [
        `# Review comments in ${slug(call.repo)}#${request.id}: ${comments.length}${comments.length === all.length ? "" : ` (filtered from ${all.length})`}`,
        `${range}, by file and thread`
      ],
      line: (c) => {
        const where = c.line === undefined ? c.path : `${c.path}:${c.line}`
        const marker = c.replyTo === undefined ? "" : " ↳ reply"
        return `### ${where}${marker} · ${who(c.author)} · ${day(c.createdAt)} · ${c.url}\n${clip(c.body, MAX_BODY_BYTES, "comment")}\n`
      },
      empty: all.length === 0 ? `${slug(call.repo)}#${request.id} has no review comments.` : `No review comments match the filters (of ${all.length}).`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
