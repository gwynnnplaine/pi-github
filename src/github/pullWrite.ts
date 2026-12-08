/** The GitHub calls the PR write actions share: reading a PR to write to, the default branch, the head guard, and review requests. */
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
  head: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
  base: Schema.Struct({ ref: Schema.String })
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
  readonly headRef: string
  /** The branch the PR merges into; its rules decide the allowed merge methods. */
  readonly baseRef: string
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
      headSha: pr.head.sha,
      headRef: pr.head.ref,
      baseRef: pr.base.ref
    }))
  )

const RepoJson = Schema.Struct({ default_branch: Schema.String })

/** The branch a new PR targets when none is named. Merge settings live in `mergePolicy.ts`: REST shows them to admins only. */
export const readDefaultBranch = (operation: string, repo: Repo) =>
  restGet(operation, base(repo), RepoJson).pipe(Effect.map((r) => r.default_branch))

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
