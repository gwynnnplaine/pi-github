/** The message a finished watch sends the agent: the verdict first, then what to do next. */
import { absurd } from "effect/Function"
import { countsOf } from "../github/checkLogs.ts"
import type { Check } from "../github/pull.ts"
import type { Outcome, Waker } from "./machine.ts"

/** A watched PR. */
export interface Target {
  /** `owner/name`. */
  readonly repo: string
  readonly number: number
  readonly url: string
}

/** How the watch ran, for the closing line and the `github.watch` span. */
export interface Run {
  readonly reads: number
  readonly elapsedMs: number
  /** The waker at the end of the watch. */
  readonly waker: Waker
  /** Why the watch fell back from events to polling, if it did. */
  readonly fallback: string | undefined
}

export const keyOf = (target: Pick<Target, "repo" | "number">): string => `${target.repo}#${target.number}`

export const durationOf = (ms: number): string => {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
}

const short = (sha: string): string => sha.slice(0, 7)

const names = (checks: ReadonlyArray<Check>): string => checks.map((c) => c.name).join(", ")

/** The verdict a watch reached, in one word for the UI and the span. */
export const verdictOf = (outcome: Outcome): "passed" | "failed" | "no checks" | "timed out" | "closed" | "lost" => {
  switch (outcome.kind) {
    case "Finished":
      return outcome.checks.some((c) => c.outcome === "failed") ? "failed" : "passed"
    case "NoChecks":
      return "no checks"
    case "TimedOut":
      return "timed out"
    case "Closed":
      return "closed"
    case "Lost":
      return "lost"
    default:
      return absurd(outcome)
  }
}

/** The checks whose logs the report shows: the failed ones of a finished watch. */
export const failedOf = (outcome: Outcome): ReadonlyArray<Check> =>
  outcome.kind === "Finished" ? outcome.checks.filter((c) => c.outcome === "failed") : []

/**
 * The report. `logs` is the checkLogs text for `failedOf(outcome)`, when there
 * are failed checks; the report names the next step for every outcome.
 */
export const reportOf = (target: Target, outcome: Outcome, run: Run, logs: string | undefined): string => {
  const pr = keyOf(target)
  const how = run.waker === "events"
    ? `woken by GitHub events, ${run.reads} reads`
    : `polled, ${run.reads} reads${run.fallback === undefined ? "" : `; events unavailable: ${run.fallback}`}`
  const footer = `(${durationOf(run.elapsedMs)}, ${how})`
  switch (outcome.kind) {
    case "Finished": {
      const failed = failedOf(outcome)
      const counts = countsOf(outcome.checks)
      if (failed.length === 0) return `CI passed on ${pr} at ${short(outcome.headSha)}: ${counts}. ${target.url} ${footer}`
      return [
        `CI failed on ${pr} at ${short(outcome.headSha)}: ${counts}. ${target.url} ${footer}`,
        `Failed: ${names(failed)}. Fix them and push, then github watch_checks again; github_write rerun_checks re-runs a flaky one.`,
        ...(logs === undefined ? [] : [logs])
      ].join("\n\n")
    }
    case "NoChecks":
      return `No checks started on ${pr} at ${short(outcome.headSha)} within ${durationOf(outcome.afterMs)}: the repository may run no CI for this branch, or its workflows are waiting for approval. ${target.url} ${footer}`
    case "TimedOut":
      return `Stopped watching ${pr} at ${short(outcome.headSha)} after ${durationOf(outcome.afterMs)} with ${outcome.running.length} still running: ${names(outcome.running)}. Call github watch_checks again to keep waiting. ${target.url} ${footer}`
    case "Closed":
      return `${pr} was ${outcome.state} during the watch, at ${short(outcome.headSha)}, so the watch ended. ${target.url} ${footer}`
    case "Lost":
      return `Stopped watching ${pr}: ${outcome.reason} github list_pr_checks id ${target.number} shows the checks now. ${footer}`
    default:
      return absurd(outcome)
  }
}
