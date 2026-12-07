/** reply_thread: replies to a review thread, resolves or reopens it, or both. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { defineAction, NotFound, reply } from "../../actions/action.ts"
import type { GhFailed } from "../../github/gh.ts"
import { replyOnThread, setThreadResolved } from "../../github/issueWrite.ts"
import type { WriteParams } from "../../spec.ts"

interface Request {
  readonly threadId: string
  readonly body: string | undefined
  readonly resolved: boolean | undefined
}

const verb = (isResolved: boolean): string => (isResolved ? "resolve" : "reopen")

export default defineAction<Request, WriteParams>({
  parse: (params) => {
    if (params.threadId === undefined) return Result.fail("threadId is required: the review thread id github list_review_comments printed.")
    const body = params.body === undefined || params.body.trim() === "" ? undefined : params.body
    if (body === undefined && params.resolved === undefined) {
      return Result.fail("give at least one of body (the reply text) and resolved (true resolves the thread, false reopens it).")
    }
    return Result.succeed({ threadId: params.threadId, body, resolved: params.resolved })
  },
  run: Effect.fn("github.reply_thread")(function*(request, call) {
    const notFound = (error: GhFailed): Effect.Effect<never, GhFailed | NotFound> =>
      error.isNotFound
        ? Effect.fail(new NotFound({ action: call.action, what: `review thread ${request.threadId}`, hint: "Run github list_review_comments to get thread ids." }))
        : Effect.fail(error)
    const url = request.body === undefined
      ? undefined
      : yield* replyOnThread(call.action, request.threadId, request.body).pipe(Effect.catchTag("GhFailed", notFound))
    const hasReplied = request.body !== undefined
    const replied = hasReplied ? `Replied on review thread ${request.threadId}${url === undefined ? "" : `: ${url}`}` : undefined
    if (request.resolved === undefined) {
      return reply(replied ?? "", { threadId: request.threadId, url, isResolved: undefined })
    }
    const outcome = yield* Effect.result(setThreadResolved(call.action, request.threadId, request.resolved))
    if (Result.isFailure(outcome)) {
      if (!hasReplied) return yield* Effect.fail(outcome.failure).pipe(Effect.catchTag("GhFailed", notFound))
      return reply(
        `${replied}. The reply was posted, but the thread was NOT ${request.resolved ? "resolved" : "reopened"} or that is uncertain: ${outcome.failure.message}`,
        { threadId: request.threadId, url, isResolved: undefined, isPartial: true }
      )
    }
    const done = request.resolved ? "Resolved" : "Reopened"
    return reply(hasReplied ? `${replied}. ${done} the thread.` : `${done} review thread ${request.threadId}.`, {
      threadId: request.threadId,
      url,
      isResolved: request.resolved,
      action: verb(request.resolved)
    })
  })
})
