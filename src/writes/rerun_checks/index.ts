/** rerun_checks: re-runs a PR head's failing checks, or the one named. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import type { WriteParams } from "../../spec.ts"
import { defineAction, type FailedStep, NotFound, parsePull, PartialWrite, pullNumberOf, reply } from "../../actions/action.ts"
import { restSendIgnoring } from "../../github/gh.ts"
import { type Check, fetchChecks, fetchPull } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"

interface Request {
  readonly id: number | undefined
  readonly check: string | undefined
}

const isActions = (check: Check): boolean => check.app === "github-actions"

export default defineAction<Request, WriteParams>({
  parse: (params) => Result.map(parsePull(params), ({ id }) => ({ id, check: params.check })),
  run: Effect.fn("github.rerun_checks")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* fetchPull(call.action, call.repo, number)
    const checks = yield* fetchChecks(call.action, call.repo, pr.headSha)
    const wanted = request.check?.toLowerCase()
    const chosen = wanted === undefined ? checks.filter((c) => c.outcome === "failed") : checks.filter((c) => c.name.toLowerCase() === wanted)
    if (wanted !== undefined && chosen.length === 0) {
      return yield* new NotFound({
        action: call.action,
        what: `a check named "${request.check}" on ${repo}#${number} at ${pr.headSha.slice(0, 7)}`,
        hint: `Checks there: ${checks.map((c) => c.name).join(", ") || "none"}.`
      })
    }
    if (chosen.length === 0) {
      return reply(`No failing checks on ${repo}#${number} at ${pr.headSha.slice(0, 7)}: ${pr.url}\nNothing was re-run.`, {
        repo,
        number,
        url: pr.url,
        headSha: pr.headSha,
        rerun: [],
        failed: []
      })
    }
    const results = yield* Effect.forEach(chosen, (check) =>
      Effect.result(
        restSendIgnoring(
          call.action,
          "POST",
          isActions(check) ? `/repos/${repo}/actions/jobs/${check.id}/rerun` : `/repos/${repo}/check-runs/${check.id}/rerequest`,
          []
        )
      ).pipe(Effect.map((result) => ({ check, result }))))
    const rerun = results.filter((r) => Result.isSuccess(r.result)).map((r) => r.check.name)
    const failed = results.flatMap((r): ReadonlyArray<FailedStep> =>
      Result.isFailure(r.result) ? [{ label: `re-run ${r.check.name}`, reason: r.result.failure.message }] : [])
    const [only] = results
    if (results.length === 1 && only !== undefined && Result.isFailure(only.result)) return yield* only.result.failure
    if (failed.length > 0) {
      return yield* new PartialWrite({
        action: call.action,
        subject: `${repo}#${number} checks at ${pr.headSha.slice(0, 7)}`,
        url: pr.url,
        applied: rerun.map((name) => `re-ran ${name}`),
        failed,
        skipped: [],
        readBack: `github list_pr_checks id ${number}`
      })
    }
    return reply(
      [`Re-ran ${rerun.length} check${rerun.length === 1 ? "" : "s"} on ${repo}#${number} at ${pr.headSha.slice(0, 7)}: ${pr.url}`, ...rerun.map((name) => `- ${name}`)].join("\n"),
      { repo, number, url: pr.url, headSha: pr.headSha, rerun }
    )
  })
})
