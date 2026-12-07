/** The GitHub calls the PR write actions share: reading a PR to write to, label and reviewer steps, and the step runner that reports partial failure. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { InvalidRequest } from "../actions/action.ts"
import type { AnyActionName } from "../spec.ts"
import type { Gh, GhFailed, UnexpectedResponse } from "./gh.ts"
import { type Field, restGet, restSendIgnoring } from "./gh.ts"
import { type Repo, slug } from "./repo.ts"

const base = (repo: Repo) => `/repos/${repo.owner}/${repo.name}`

const PullJson = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  draft: Schema.optional(Schema.Boolean),
  merged: Schema.optional(Schema.Boolean),
  html_url: Schema.String,
  node_id: Schema.String,
  head: Schema.Struct({ sha: Schema.String })
})

/** A PR as a write needs it: its GraphQL node id and head commit. */
export interface WritablePull {
  readonly number: number
  readonly title: string
  /** open, closed or merged. */
  readonly state: string
  readonly isDraft: boolean
  readonly url: string
  /** The GraphQL id (`PR_…`) the ready and auto-merge mutations take. */
  readonly nodeId: string
  /** The full head commit SHA. */
  readonly headSha: string
}

export const readPull = (operation: string, repo: Repo, number: number) =>
  restGet(operation, `${base(repo)}/pulls/${number}`, PullJson).pipe(
    Effect.map((pr): WritablePull => ({
      number: pr.number,
      title: pr.title,
      state: pr.merged === true ? "merged" : pr.state,
      isDraft: pr.draft ?? false,
      url: pr.html_url,
      nodeId: pr.node_id,
      headSha: pr.head.sha
    }))
  )

const RepoJson = Schema.Struct({
  default_branch: Schema.String,
  allow_merge_commit: Schema.optional(Schema.Boolean),
  allow_squash_merge: Schema.optional(Schema.Boolean),
  allow_rebase_merge: Schema.optional(Schema.Boolean)
})

export type MergeMethod = "merge" | "squash" | "rebase"

export interface RepoSettings {
  readonly defaultBranch: string
  /** The first merge method the repository allows (merge, squash, rebase); `merge` when it reports none. */
  readonly defaultMethod: MergeMethod
}

export const readRepoSettings = (operation: string, repo: Repo) =>
  restGet(operation, base(repo), RepoJson).pipe(
    Effect.map((r): RepoSettings => ({
      defaultBranch: r.default_branch,
      defaultMethod: r.allow_merge_commit === true ? "merge" : r.allow_squash_merge === true ? "squash" : r.allow_rebase_merge === true ? "rebase" : "merge"
    }))
  )

/** Fails unless the PR's head commit starts with what the caller read (`expected`): the guard before merging or approving. */
export const requireHead = (action: AnyActionName, repo: Repo, pr: WritablePull, expected: string) =>
  pr.headSha.toLowerCase().startsWith(expected.toLowerCase())
    ? Effect.void
    : Effect.fail(new InvalidRequest({
      action,
      reason: `${slug(repo)}#${pr.number} head moved from ${expected} to ${pr.headSha}; re-read the PR and review the new commits (github pr_overview), then pass the new expectedHeadSha. Nothing was changed.`
    }))

/** One write in a sequence: what it does, and the sentence reporting it once done. */
export interface Step {
  readonly label: string
  readonly run: Effect.Effect<string, GhFailed | UnexpectedResponse, Gh>
}

export interface StepsOutcome {
  /** What each completed step reported, in order. */
  readonly applied: ReadonlyArray<string>
  /** The step that failed and why; `undefined` when all ran. */
  readonly failed: { readonly label: string; readonly error: GhFailed | UnexpectedResponse } | undefined
  /** The labels of steps never attempted after the failure. */
  readonly skipped: ReadonlyArray<string>
}

/** Runs the steps in order and stops at the first failure, keeping what was applied before it. */
export const runSteps = Effect.fn("github.steps")(function*(steps: ReadonlyArray<Step>) {
  const applied: Array<string> = []
  for (const [index, step] of steps.entries()) {
    const result = yield* Effect.result(step.run)
    if (Result.isFailure(result)) {
      return { applied, failed: { label: step.label, error: result.failure }, skipped: steps.slice(index + 1).map((s) => s.label) } satisfies StepsOutcome
    }
    applied.push(result.success)
  }
  return { applied, failed: undefined, skipped: [] } satisfies StepsOutcome
})

/** The outcome as markdown bullets: what was applied, what failed (with its error), what did not run. */
export const stepsLines = (outcome: StepsOutcome): ReadonlyArray<string> => [
  ...outcome.applied.map((line) => `- ${line}`),
  ...(outcome.failed === undefined ? [] : [`- FAILED ${outcome.failed.label}: ${outcome.failed.error.message}`]),
  ...outcome.skipped.map((label) => `- not run: ${label}`)
]

/** The outcome as reply details. */
export const stepsDetails = (outcome: StepsOutcome) => ({
  applied: outcome.applied,
  failed: outcome.failed?.label,
  skipped: outcome.skipped
})

export const addLabelsStep = (operation: string, repo: Repo, number: number, labels: ReadonlyArray<string>): Step => ({
  label: `add labels ${labels.join(", ")}`,
  run: restSendIgnoring(operation, "POST", `${base(repo)}/issues/${number}/labels`, labels.map((l): Field => ["labels[]", l])).pipe(
    Effect.as(`added labels ${labels.join(", ")}`)
  )
})

/** Removes one label; a label that is not on the PR is reported, not failed. */
export const removeLabelStep = (operation: string, repo: Repo, number: number, label: string): Step => ({
  label: `remove label ${label}`,
  run: restSendIgnoring(operation, "DELETE", `${base(repo)}/issues/${number}/labels/${encodeURIComponent(label)}`, []).pipe(
    Effect.as(`removed label ${label}`),
    Effect.catchTag("GhFailed", (error) => (error.isNotFound ? Effect.succeed(`label ${label} was not set`) : Effect.fail(error)))
  )
})

/** Requests review from logins, and from teams written `org/team`, in one call. */
export const reviewersStep = (operation: string, repo: Repo, number: number, reviewers: ReadonlyArray<string>): Step => ({
  label: `request review from ${reviewers.join(", ")}`,
  run: restSendIgnoring(operation, "POST", `${base(repo)}/pulls/${number}/requested_reviewers`, reviewerFields(reviewers)).pipe(
    Effect.as(`requested review from ${reviewers.join(", ")}`)
  )
})

const reviewerFields = (reviewers: ReadonlyArray<string>): ReadonlyArray<Field> =>
  reviewers.map((r): Field => {
    const slash = r.indexOf("/")
    return slash === -1 ? ["reviewers[]", r] : ["team_reviewers[]", r.slice(slash + 1)]
  })
