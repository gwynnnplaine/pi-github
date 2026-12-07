/** list_review_comments: a PR's review threads with their comments, filtered, one item per thread. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchReviewThreads, type ReviewThread } from "../../github/threads.ts"
import { slug } from "../../github/repo.ts"
import { clip, renderPage } from "../../paging.ts"
import { day, defineAction, keyOf, parsePull, parseTime, perPageOf, pullNumberOf, reply, startOf, who } from "../action.ts"

const MAX_BODY_BYTES = 8 * 1024

export type ThreadState = "unresolved" | "resolved" | "all"

interface ReviewCommentsRequest {
  readonly id: number | undefined
  readonly perPage: number
  readonly author: string | undefined
  readonly path: string | undefined
  readonly since: number | undefined
  readonly until: number | undefined
  readonly threadState: ThreadState
}

/** The filters a thread must pass; `author`, `since` and `until` need one comment that satisfies all of them. */
export type ThreadFilter = Pick<ReviewCommentsRequest, "author" | "path" | "since" | "until" | "threadState">

/** Whether `thread` passes `filter`. `author` is lowercase. */
export const isThreadShown = (thread: ReviewThread, filter: ThreadFilter): boolean => {
  if (filter.path !== undefined && thread.path !== filter.path) return false
  if (filter.threadState === "unresolved" && thread.isResolved) return false
  if (filter.threadState === "resolved" && !thread.isResolved) return false
  if (filter.author === undefined && filter.since === undefined && filter.until === undefined) return true
  return thread.comments.some((c) => {
    const at = Date.parse(c.createdAt)
    if (filter.author !== undefined && c.author?.toLowerCase() !== filter.author) return false
    if (filter.since !== undefined && !(at >= filter.since)) return false
    if (filter.until !== undefined && !(at <= filter.until)) return false
    return true
  })
}

/** One thread as the reply prints it: a heading with its id, then every comment it holds. */
export const threadBlock = (thread: ReviewThread): string => {
  const where = thread.line === undefined ? thread.path : `${thread.path}:${thread.line}`
  const marks = [thread.isResolved ? "resolved" : "unresolved", ...(thread.isOutdated ? ["outdated"] : [])]
  const comments = thread.comments.map((c) => `${who(c.author)} · ${day(c.createdAt)} · ${c.url}\n${clip(c.body, MAX_BODY_BYTES, "comment")}`)
  const cut = thread.commentCount > thread.comments.length ? [`[${thread.commentCount - thread.comments.length} more comments not shown]`] : []
  return [`### ${where} · ${marks.join(", ")} · threadId ${thread.id}`, ...comments, ...cut, ""].join("\n\n").trimEnd() + "\n"
}

export default defineAction<ReviewCommentsRequest>({
  parse: (params) => {
    const target = parsePull(params)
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
      until: until.success,
      threadState: params.threadState ?? "all"
    })
  },
  run: Effect.fn("github.list_review_comments")(function*(request, call) {
    const number = yield* pullNumberOf(call, request.id)
    const all = yield* fetchReviewThreads(call.action, call.repo, number)
    const threads = all.filter((t) => isThreadShown(t, request))
    const key = keyOf(call, `#${number}`, request.author, request.path, request.threadState, call.params.since, call.params.until)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: threads.length,
      items: threads.slice(position.shown, position.shown + request.perPage),
      header: (range) => [
        `# Review threads in ${slug(call.repo)}#${number}: ${threads.length}${threads.length === all.length ? "" : ` (filtered from ${all.length})`}`,
        `${range}, by file and position`
      ],
      line: threadBlock,
      footer: () => ["github_write reply_thread with threadId replies to or resolves a thread."],
      empty: all.length === 0 ? `${slug(call.repo)}#${number} has no review threads.` : `No review threads match the filters (of ${all.length}).`
    })
    return reply(out.text, { repo: slug(call.repo), number, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
