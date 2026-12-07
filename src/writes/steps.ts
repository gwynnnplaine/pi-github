/**
 * Writes made of several requests (a PR and then its labels, an issue's
 * fields and then its assignees). GitHub has no transaction across them, so
 * each runs in order and the outcome names exactly what was applied.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { type Call, PartialWrite } from "../actions/action.ts"
import type { Gh, GhFailed, UnexpectedResponse } from "../github/gh.ts"
import { addIssueLabels, removeIssueLabel } from "../github/issueWrite.ts"
import { requestReviewers } from "../github/pullWrite.ts"
import type { Repo } from "../github/repo.ts"

/** One request of a write, and the past-tense line reporting it once done. */
export interface Step {
  readonly label: string
  readonly run: Effect.Effect<string, GhFailed | UnexpectedResponse, Gh>
}

/** What the steps change, for the reply and for a PartialWrite. */
export interface Subject {
  /** Such as `o/r#12`. */
  readonly name: string
  readonly url: string | undefined
  /** The read that shows its current state, such as `github pr_overview id 12`. */
  readonly readBack: string
}

/**
 * Runs `steps` in order and stops at the first failure. `before` lists what
 * this write already applied (such as the PR it created). Nothing applied:
 * the failing step's own error, which says whether GitHub refused it. Else
 * a PartialWrite naming what was applied, what failed and what was not tried.
 */
export const runSteps = Effect.fn("github.steps")(function*(
  call: Call<unknown>,
  subject: Subject,
  steps: ReadonlyArray<Step>,
  before: ReadonlyArray<string> = []
) {
  const applied = [...before]
  for (const [index, step] of steps.entries()) {
    const result = yield* Effect.result(step.run)
    if (Result.isFailure(result)) {
      if (applied.length === 0) return yield* result.failure
      return yield* new PartialWrite({
        action: call.action,
        subject: subject.name,
        url: subject.url,
        applied,
        failed: [{ label: step.label, reason: result.failure.message }],
        skipped: steps.slice(index + 1).map((s) => s.label),
        readBack: subject.readBack
      })
    }
    applied.push(result.success)
  }
  return applied
})

/** Adds labels to an issue or PR (one request). */
export const addLabelsStep = (call: Call<unknown>, repo: Repo, number: number, labels: ReadonlyArray<string>): Step => ({
  label: `add labels ${labels.join(", ")}`,
  run: Effect.as(addIssueLabels(call.action, repo, number, labels), `added labels ${labels.join(", ")}`)
})

/** Removes one label from an issue or PR; a label it does not carry is reported, not failed. */
export const removeLabelStep = (call: Call<unknown>, repo: Repo, number: number, label: string): Step => ({
  label: `remove label ${label}`,
  run: removeIssueLabel(call.action, repo, number, label).pipe(
    Effect.as(`removed label ${label}`),
    Effect.catchTag("GhFailed", (error) => (error.isNotFound ? Effect.succeed(`label ${label} was not set`) : Effect.fail(error)))
  )
})

/** Requests review on a PR from logins, and from teams written `org/team` (one request). */
export const reviewersStep = (call: Call<unknown>, repo: Repo, number: number, reviewers: ReadonlyArray<string>): Step => ({
  label: `request review from ${reviewers.join(", ")}`,
  run: Effect.as(requestReviewers(call.action, repo, number, reviewers), `requested review from ${reviewers.join(", ")}`)
})
