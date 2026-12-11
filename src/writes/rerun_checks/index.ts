/** rerun_checks: re-runs a PR head's failing check runs, or the one named; commit statuses are named, not re-run. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { type FailedStep, InvalidRequest, NotFound, parsePull, PartialWrite, pullNumberOf, reply } from "../../actions/action.ts"
import { restSendIgnoring } from "../../github/gh.ts"
import { type Check, type CheckRun, type CommitStatus, fetchChecks, fetchPull, type Pull } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, done, previewOf, toConfirm } from "../write.ts"

interface Request {
  readonly id: number | undefined
  readonly check: string | undefined
}

/** GitHub Actions re-runs a job; any other app is asked to re-run its check. */
const rerunPathOf = (repo: string, run: CheckRun): string =>
  run.app === "github-actions" ? `/repos/${repo}/actions/jobs/${run.id}/rerun` : `/repos/${repo}/check-runs/${run.id}/rerequest`

const isRun = (check: Check): check is CheckRun => check.kind === "run"

const isStatus = (check: Check): check is CommitStatus => check.kind === "status"

/** Why a commit status is not re-run here, and where it can be. */
const notRerunOf = (status: CommitStatus): string =>
  `${status.name} is a commit status, set by whatever reports it; re-run it there${status.url === undefined ? " (GitHub gives no link)" : `: ${status.url}`}`

interface Plan {
  readonly repo: string
  readonly number: number
  readonly pr: Pull
  /** `o/r#12 at a1b2c3d`. */
  readonly at: string
  readonly runs: ReadonlyArray<CheckRun>
  /** Failing commit statuses, named in the reply but not re-run. */
  readonly statuses: ReadonlyArray<CommitStatus>
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`

export default defineWrite<Request, Plan>({
  parse: (params) => Result.map(parsePull(params), ({ id }) => ({ id, check: params.check })),
  plan: Effect.fn("github.rerun_checks.plan")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* fetchPull(call.action, call.repo, number)
    const at = `${repo}#${number} at ${pr.headSha.slice(0, 7)}`
    const checks = yield* fetchChecks(call.action, call.repo, pr.headSha)
    const wanted = request.check?.toLowerCase()
    const chosen = wanted === undefined ? checks.filter((c) => c.outcome === "failed") : checks.filter((c) => c.name.toLowerCase() === wanted)
    if (wanted !== undefined && chosen.length === 0) {
      return yield* new NotFound({
        action: call.action,
        what: `a check named "${request.check}" on ${at}`,
        hint: `Checks there: ${checks.map((c) => c.name).join(", ") || "none"}.`
      })
    }
    const runs = chosen.filter(isRun)
    const statuses = chosen.filter(isStatus)
    const shared = { repo, number, url: pr.url, headSha: pr.headSha }
    if (runs.length === 0 && statuses.length > 0) {
      if (wanted !== undefined) {
        return yield* new InvalidRequest({ action: call.action, reason: `${statuses.map(notRerunOf).join("; ")}. Nothing was changed.` })
      }
      return done(reply(
        [`No failing check run to re-run on ${at}: ${pr.url}`, ...statuses.map((s) => `Not re-run: ${notRerunOf(s)}`), "Nothing was re-run."].join("\n"),
        { ...shared, rerun: [], notRerun: statuses.map((s) => s.name) }
      ))
    }
    if (runs.length === 0) {
      return done(reply(`No failing checks on ${at}: ${pr.url}\nNothing was re-run.`, { ...shared, rerun: [], notRerun: [] }))
    }
    return toConfirm({ repo, number, pr, at, runs, statuses })
  }),
  preview: (plan) =>
    previewOf([
      `Re-run ${plural(plan.runs.length, "check")} on ${plan.at}:`,
      ...plan.runs.map((run) => `- ${run.name}`),
      ...plan.statuses.map((status) => `Not re-run: ${status.name}, a commit status`)
    ], []),
  apply: Effect.fn("github.rerun_checks")(function*(plan, call) {
    const { repo, number, pr, at, runs, statuses } = plan
    const shared = { repo, number, url: pr.url, headSha: pr.headSha }
    const results = yield* Effect.forEach(runs, (run) =>
      Effect.result(restSendIgnoring(call.action, "POST", rerunPathOf(repo, run), [])).pipe(Effect.map((result) => ({ run, result }))))
    const rerun = results.filter((r) => Result.isSuccess(r.result)).map((r) => r.run.name)
    const failed = results.flatMap((r): ReadonlyArray<FailedStep> =>
      Result.isFailure(r.result) ? [{ label: `re-run ${r.run.name}`, reason: r.result.failure.message }] : [])
    const [only] = results
    if (results.length === 1 && statuses.length === 0 && only !== undefined && Result.isFailure(only.result)) return yield* only.result.failure
    if (failed.length > 0) {
      return yield* new PartialWrite({
        action: call.action,
        subject: `${repo}#${number} checks at ${pr.headSha.slice(0, 7)}`,
        url: pr.url,
        applied: rerun.map((name) => `re-ran ${name}`),
        failed,
        skipped: statuses.map(notRerunOf),
        readBack: `github list_pr_checks id ${number}`
      })
    }
    return reply(
      [
        `Re-ran ${plural(rerun.length, "check")} on ${at}: ${pr.url}`,
        ...rerun.map((name) => `- ${name}`),
        ...statuses.map((s) => `Not re-run: ${notRerunOf(s)}`)
      ].join("\n"),
      { ...shared, rerun, notRerun: statuses.map((s) => s.name) }
    )
  })
})
