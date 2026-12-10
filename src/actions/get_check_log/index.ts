/** get_check_log: the tail of the failing checks' logs on a PR's head commit. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { checkLogs, countsOf } from "../../github/checkLogs.ts"
import { fetchChecks, fetchPull } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { defineAction, NotFound, parsePull, pullNumberOf, reply } from "../action.ts"

/** Lines per log when tailLines is not given. */
const DEFAULT_TAIL_LINES = 200

interface CheckLogRequest {
  readonly id: number | undefined
  readonly check: string | undefined
  readonly tailLines: number
}

export default defineAction<CheckLogRequest>({
  parse: (params) => Result.map(parsePull(params), (target) => ({ ...target, check: params.check?.trim(), tailLines: params.tailLines ?? DEFAULT_TAIL_LINES })),
  run: Effect.fn("github.get_check_log")(function*(request, call) {
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* fetchPull(call.action, call.repo, number)
    const checks = yield* fetchChecks(call.action, call.repo, pr.headSha)
    const at = `${slug(call.repo)}#${number} at ${pr.headSha.slice(0, 7)}`
    const wanted = request.check === undefined || request.check === ""
      ? checks.filter((c) => c.outcome === "failed")
      : checks.filter((c) => c.name.toLowerCase() === request.check?.toLowerCase())
    if (wanted.length === 0) {
      if (request.check !== undefined && request.check !== "") {
        return yield* new NotFound({
          action: call.action,
          what: `check "${request.check}" on ${at}`,
          hint: checks.length === 0 ? "The commit has no checks or statuses." : `Its checks are: ${checks.map((c) => c.name).join(", ")}.`
        })
      }
      const text = checks.length === 0 ? `No checks or statuses on ${at}, so nothing failed.` : `No check failed on ${at}: ${checks.length} checks (${countsOf(checks)}).`
      return reply(text, { repo: slug(call.repo), number, headSha: pr.headSha, checks: checks.length, logs: 0 })
    }
    const title = `# Check logs on ${at}: ${wanted.length} of ${checks.length} checks, last ${request.tailLines} lines each`
    const { text, logged } = yield* checkLogs(call.action, call.repo, title, wanted, request.tailLines)
    return reply(text, {
      repo: slug(call.repo),
      number,
      headSha: pr.headSha,
      checks: wanted.map((c) => ({
        kind: c.kind,
        id: c.kind === "run" ? c.id : null,
        name: c.name,
        app: c.kind === "run" ? c.app ?? null : null,
        url: c.url ?? null,
        hasLog: logged.has(c)
      }))
    })
  })
})
