/** The GitHub calls the PR write actions share: reading a PR to write to, repository merge settings, the head guard, and review requests. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { InvalidRequest } from "../actions/action.ts"
import type { AnyActionName } from "../spec.ts"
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

const HEAD_SHA = /^[0-9a-f]{7,40}$/i

/** Accepts a head SHA or a prefix of at least 7 hex characters; a shorter prefix would match heads the caller never read. */
export const parseHeadSha = (raw: string): Result.Result<string, string> =>
  HEAD_SHA.test(raw.trim())
    ? Result.succeed(raw.trim())
    : Result.fail(`expectedHeadSha "${raw}" must be the head SHA github pr_overview printed, at least 7 hex characters.`)

/** Fails unless the PR's head commit starts with what the caller read (`expected`): the guard before merging or approving. */
export const requireHead = (action: AnyActionName, repo: Repo, pr: WritablePull, expected: string) =>
  pr.headSha.toLowerCase().startsWith(expected.toLowerCase())
    ? Effect.void
    : Effect.fail(new InvalidRequest({
      action,
      reason: `${slug(repo)}#${pr.number} head moved from ${expected} to ${pr.headSha}; re-read the PR and review the new commits (github pr_overview), then pass the new expectedHeadSha. Nothing was changed.`
    }))

/** Requests review from logins, and from teams written `org/team`, in one request. */
export const requestReviewers = (operation: string, repo: Repo, number: number, reviewers: ReadonlyArray<string>) =>
  restSendIgnoring(operation, "POST", `${base(repo)}/pulls/${number}/requested_reviewers`, reviewerFields(reviewers))

const reviewerFields = (reviewers: ReadonlyArray<string>): ReadonlyArray<Field> =>
  reviewers.map((r): Field => {
    const slash = r.indexOf("/")
    return slash === -1 ? ["reviewers[]", r] : ["team_reviewers[]", r.slice(slash + 1)]
  })
