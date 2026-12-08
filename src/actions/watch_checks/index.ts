/** watch_checks: watches a PR's CI in the background; a message reports the result. */
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import * as Result from "effect/Result"
import { fetchPull } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { POLL_MS } from "../../watch/machine.ts"
import { type KnownWaker, Watches } from "../../watch/watches.ts"
import { defineAction, InvalidRequest, parsePull, pullNumberOf, reply } from "../action.ts"

const howOf = (waker: KnownWaker): string => {
  switch (waker) {
    case "events":
      return "woken by GitHub events"
    case "polling":
      return `polling every ${POLL_MS / 1000} s`
    case "untried":
      return `woken by GitHub events when the account has them, else polling every ${POLL_MS / 1000} s`
    default:
      return absurd(waker)
  }
}

export default defineAction<{ readonly id: number | undefined }>({
  parse: (params) => Result.map(parsePull(params), ({ id }) => ({ id })),
  run: Effect.fn("github.watch_checks")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* fetchPull(call.action, call.repo, number)
    if (pr.state !== "open") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${number} is ${pr.state}, so it has no CI to wait for: ${pr.url}` })
    }
    const started = yield* Effect.flatMap(Watches, (watches) => watches.start({ repo, number, url: pr.url }))
    const at = `${repo}#${number} at ${pr.headSha.slice(0, 7)}`
    const rest = "A message arrives when no check is running, with each failed check's log. Do not poll, sleep or call github to wait for it: carry on with other work or end your turn."
    switch (started.kind) {
      case "Full":
        return yield* new InvalidRequest({
          action: call.action,
          reason: `already watching ${started.watching.length} PRs (${started.watching.join(", ")}), the most at once; github list_pr_checks id ${number} shows its checks now.`
        })
      case "Started":
      case "AlreadyWatching": {
        const how = howOf(started.waker)
        const verb = started.kind === "Started" ? "Watching" : "Already watching"
        return reply(`${verb} CI on ${at} in the background (${how}): ${pr.url}\n${rest}`, {
          repo,
          number,
          url: pr.url,
          headSha: pr.headSha,
          waker: started.waker,
          isNew: started.kind === "Started"
        })
      }
      default:
        return absurd(started)
    }
  })
})
