/** reply_thread: replies to a review thread, resolves or reopens it, or both (the reply first). */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { NotFound, reply } from "../../actions/action.ts"
import type { GhFailed } from "../../github/gh.ts"
import { replyOnThread, setThreadResolved } from "../../github/issueWrite.ts"
import { runSteps, type Step } from "../steps.ts"
import { defineWrite, previewOf, toConfirm } from "../write.ts"

interface Request {
  readonly threadId: string
  readonly body: string | undefined
  /** `true` resolves, `false` reopens, `undefined` leaves the thread as it is. */
  readonly resolved: boolean | undefined
}

const resolvedFact = (resolved: boolean | undefined): string | undefined => {
  if (resolved === undefined) return undefined
  return resolved ? "Resolve it" : "Reopen it"
}

export default defineWrite<Request, Request>({
  parse: (params) => {
    if (params.threadId === undefined) return Result.fail("threadId is required: the review thread id github list_review_comments printed.")
    const body = params.body === undefined || params.body.trim() === "" ? undefined : params.body
    if (body === undefined && params.resolved === undefined) {
      return Result.fail("give at least one of body (the reply text) and resolved (true resolves the thread, false reopens it).")
    }
    return Result.succeed({ threadId: params.threadId, body, resolved: params.resolved })
  },
  plan: (request) => Effect.succeed(toConfirm(request)),
  preview: (plan) => previewOf([`Review thread ${plan.threadId}`, resolvedFact(plan.resolved)], [["Reply", plan.body]]),
  apply: Effect.fn("github.reply_thread")(function*(request, call) {
    const { threadId, body, resolved } = request
    const steps: ReadonlyArray<Step> = [
      ...(body === undefined
        ? []
        : [{ label: "reply", run: Effect.map(replyOnThread(call.action, threadId, body), (url) => `replied${url === undefined ? "" : `: ${url}`}`) }]),
      ...(resolved === undefined
        ? []
        : [{
          label: resolved ? "resolve the thread" : "reopen the thread",
          run: Effect.as(setThreadResolved(call.action, threadId, resolved), resolved ? "resolved the thread" : "reopened the thread")
        }])
    ]
    const notFound = (error: GhFailed): Effect.Effect<never, GhFailed | NotFound> =>
      error.isNotFound
        ? Effect.fail(new NotFound({ action: call.action, what: `review thread ${threadId}`, hint: "Run github list_review_comments to get thread ids." }))
        : Effect.fail(error)
    const applied = yield* runSteps(call, { name: `review thread ${threadId}`, url: undefined, readBack: "github list_review_comments" }, steps).pipe(
      Effect.catchTag("GhFailed", notFound)
    )
    return reply(`Review thread ${threadId}: ${applied.join("; ")}.`, { threadId, applied, isResolved: resolved })
  })
})
