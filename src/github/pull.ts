/** Pull request reads: the PR itself, its files, commits, check runs and reviews. */
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import * as Schema from "effect/Schema"
import { Gh, graphql, restAll, restAllPages, restGet } from "./gh.ts"
import type { Repo } from "./repo.ts"

const base = (repo: Repo) => `/repos/${repo.owner}/${repo.name}`

const PullJson = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  draft: Schema.optional(Schema.Boolean),
  merged: Schema.optional(Schema.Boolean),
  user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  html_url: Schema.String,
  head: Schema.Struct({
    ref: Schema.String,
    sha: Schema.String,
    repo: Schema.optional(Schema.NullOr(Schema.Struct({ owner: Schema.Struct({ login: Schema.String }) })))
  }),
  base: Schema.Struct({ ref: Schema.String }),
  additions: Schema.optional(Schema.Int),
  deletions: Schema.optional(Schema.Int),
  changed_files: Schema.optional(Schema.Int),
  mergeable_state: Schema.optional(Schema.String)
})

export interface Pull {
  readonly number: number
  readonly title: string
  /** open, closed or merged. */
  readonly state: string
  readonly isDraft: boolean
  readonly author: string | undefined
  readonly url: string
  readonly headRef: string
  readonly headSha: string
  /** The head repository's owner; `undefined` when the fork was deleted. */
  readonly headOwner: string | undefined
  readonly baseRef: string
  readonly additions: number
  readonly deletions: number
  readonly changedFiles: number
}

export const fetchPull = (operation: string, repo: Repo, number: number) =>
  restGet(operation, `${base(repo)}/pulls/${number}`, PullJson).pipe(
    Effect.map((pr): Pull => ({
      number: pr.number,
      title: pr.title,
      state: pr.merged === true ? "merged" : pr.state,
      isDraft: pr.draft ?? false,
      author: pr.user?.login,
      url: pr.html_url,
      headRef: pr.head.ref,
      headSha: pr.head.sha,
      headOwner: pr.head.repo?.owner.login,
      baseRef: pr.base.ref,
      additions: pr.additions ?? 0,
      deletions: pr.deletions ?? 0,
      changedFiles: pr.changed_files ?? 0
    }))
  )

const FileJson = Schema.Struct({
  filename: Schema.String,
  status: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  patch: Schema.optional(Schema.String),
  previous_filename: Schema.optional(Schema.String)
})

/** One changed file. `id` is its 1-based place in GitHub's order, stable while the PR does not change. */
export interface Change {
  readonly id: number
  readonly filename: string
  readonly status: string
  readonly additions: number
  readonly deletions: number
  /** `undefined`: binary, or too large for GitHub to send. */
  readonly patch: string | undefined
  readonly previousFilename: string | undefined
}

const changeOf = (file: typeof FileJson.Type, index: number): Change => ({
  id: index + 1,
  filename: file.filename,
  status: file.status,
  additions: file.additions,
  deletions: file.deletions,
  patch: file.patch,
  previousFilename: file.previous_filename
})

/** Every changed file; GitHub lists at most 3,000. */
export const fetchChanges = (operation: string, repo: Repo, number: number) =>
  restAll(operation, `${base(repo)}/pulls/${number}/files`, FileJson).pipe(Effect.map((files) => files.map(changeOf)))

const CommitJson = Schema.Struct({
  sha: Schema.String,
  html_url: Schema.String,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  commit: Schema.Struct({
    message: Schema.String,
    author: Schema.NullOr(Schema.Struct({ name: Schema.String, date: Schema.String }))
  })
})

export interface Commit {
  readonly sha: string
  readonly author: string
  readonly date: string
  readonly message: string
  readonly url: string
}

const commitOf = (c: typeof CommitJson.Type): Commit => ({
  sha: c.sha,
  author: c.author?.login ?? c.commit.author?.name ?? "unknown",
  date: c.commit.author?.date ?? "",
  message: c.commit.message.trim(),
  url: c.html_url
})

/** Every commit, oldest first; GitHub lists at most 250. */
export const fetchCommits = (operation: string, repo: Repo, number: number) =>
  restAll(operation, `${base(repo)}/pulls/${number}/commits`, CommitJson).pipe(Effect.map((commits) => commits.map(commitOf)))

const CommitDetailJson = Schema.Struct({ ...CommitJson.fields, files: Schema.optional(Schema.Array(FileJson)) })

export interface CommitDetail extends Commit {
  readonly changes: ReadonlyArray<Change>
}

export const fetchCommit = (operation: string, repo: Repo, sha: string) =>
  restGet(operation, `${base(repo)}/commits/${sha}`, CommitDetailJson).pipe(
    Effect.map((c): CommitDetail => ({ ...commitOf(c), changes: (c.files ?? []).map(changeOf) }))
  )

const CheckRunsJson = Schema.Struct({
  check_runs: Schema.Array(Schema.Struct({
    id: Schema.Int,
    app: Schema.optional(Schema.NullOr(Schema.Struct({ slug: Schema.String }))),
    name: Schema.String,
    status: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
    html_url: Schema.NullOr(Schema.String),
    started_at: Schema.NullOr(Schema.String),
    completed_at: Schema.NullOr(Schema.String)
  }))
})

/** Where a check stands, worst first: what a reader looks at to see why CI is red. */
export type Outcome = "failed" | "running" | "passed" | "skipped"

/** A check run (the Checks API): an app ran it, so it may have a log and can be re-run. */
export interface CheckRun {
  readonly kind: "run"
  /** The check run id; for a GitHub Actions check it is also the job id (logs, re-runs). */
  readonly id: number
  /** The app that ran it, such as `github-actions`; `undefined` when GitHub does not say. */
  readonly app: string | undefined
  readonly name: string
  readonly outcome: Outcome
  /** GitHub's own words: the status, and the conclusion once completed. */
  readonly detail: string
  readonly url: string | undefined
}

/** A commit status (the Statuses API): a state some service set on the commit, with no log or re-run on GitHub. */
export interface CommitStatus {
  readonly kind: "status"
  /** The status context, such as `ci/jenkins`. */
  readonly name: string
  readonly outcome: Outcome
  /** `commit status: <state>`, then the description the service gave. */
  readonly detail: string
  readonly url: string | undefined
}

/** Anything that reports on a commit. Logs and re-runs take a `CheckRun` only, so a status cannot reach them. */
export type Check = CheckRun | CommitStatus

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"])
const SKIPPED = new Set(["skipped", "neutral"])

export const outcomeOf = (status: string, conclusion: string | null): Outcome => {
  if (status !== "completed" || conclusion === null) return "running"
  if (FAILED.has(conclusion)) return "failed"
  if (SKIPPED.has(conclusion)) return "skipped"
  return "passed"
}

export const OUTCOME_ORDER: ReadonlyArray<Outcome> = ["failed", "running", "passed", "skipped"]

/** The combined status: the latest status per context. */
const CombinedStatusJson = Schema.Struct({
  statuses: Schema.Array(Schema.Struct({
    context: Schema.String,
    state: Schema.Literals(["error", "failure", "pending", "success"]),
    description: Schema.NullOr(Schema.String),
    target_url: Schema.NullOr(Schema.String)
  }))
})

type StatusState = (typeof CombinedStatusJson.Type)["statuses"][number]["state"]

const statusOutcomeOf = (state: StatusState): Outcome => {
  switch (state) {
    case "error":
    case "failure":
      return "failed"
    case "pending":
      return "running"
    case "success":
      return "passed"
    default:
      return absurd(state)
  }
}

/**
 * Everything that reports on `sha`, worst outcome first: its check runs and
 * its commit statuses, read in parallel. The one place a `Check` is built, so
 * no reader sees one kind without the other.
 */
export const fetchChecks = (operation: string, repo: Repo, sha: string) =>
  Effect.all([
    restAllPages(operation, `${base(repo)}/commits/${sha}/check-runs`, CheckRunsJson),
    restAllPages(operation, `${base(repo)}/commits/${sha}/status`, CombinedStatusJson)
  ], { concurrency: 2 }).pipe(
    Effect.map(([runPages, statusPages]): ReadonlyArray<Check> => [
      ...runPages.flatMap((page) => page.check_runs).map((run): CheckRun => ({
        kind: "run",
        id: run.id,
        app: run.app?.slug,
        name: run.name,
        outcome: outcomeOf(run.status, run.conclusion),
        detail: run.conclusion === null ? run.status : run.conclusion,
        url: run.html_url ?? undefined
      })),
      ...statusPages.flatMap((page) => page.statuses).map((status): CommitStatus => ({
        kind: "status",
        name: status.context,
        outcome: statusOutcomeOf(status.state),
        detail: `commit status: ${status.state}${status.description === null || status.description === "" ? "" : `, ${status.description}`}`,
        url: status.target_url === null || status.target_url === "" ? undefined : status.target_url
      }))
    ].toSorted((a, b) => OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome) || a.name.localeCompare(b.name)))
  )

const ReviewJson = Schema.Struct({ state: Schema.String, user: Schema.NullOr(Schema.Struct({ login: Schema.String })) })

/** Each reviewer's latest review state, which is what GitHub's merge rules read. */
export const fetchReviewStates = (operation: string, repo: Repo, number: number) =>
  restAll(operation, `${base(repo)}/pulls/${number}/reviews`, ReviewJson).pipe(
    Effect.map((reviews) => {
      const latest = new Map<string, string>()
      for (const review of reviews) {
        if (review.state === "PENDING" || review.state === "COMMENTED") continue
        latest.set(review.user?.login ?? "ghost", review.state.toLowerCase())
      }
      return latest
    })
  )

const ReviewCommentJson = Schema.Struct({
  id: Schema.Int,
  user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  body: Schema.String,
  created_at: Schema.String,
  html_url: Schema.String,
  path: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Int)),
  in_reply_to_id: Schema.optional(Schema.Int)
})

export interface ReviewComment {
  readonly id: number
  readonly author: string | undefined
  readonly body: string
  readonly createdAt: string
  readonly url: string
  readonly path: string
  readonly line: number | undefined
  /** The comment this one answers, in the same review thread. */
  readonly replyTo: number | undefined
}

export const fetchReviewComments = (operation: string, repo: Repo, number: number) =>
  restAll(operation, `${base(repo)}/pulls/${number}/comments`, ReviewCommentJson).pipe(
    Effect.map((comments) =>
      comments.map((c): ReviewComment => ({
        id: c.id,
        author: c.user?.login,
        body: c.body.trim(),
        createdAt: c.created_at,
        url: c.html_url,
        path: c.path,
        line: c.line ?? undefined,
        replyTo: c.in_reply_to_id
      }))
    )
  )

/**
 * The text of a GitHub Actions job's log; `gh api` follows GitHub's redirect
 * to it. Logs carry terminal colour codes, which gh refuses to print without
 * `--allow-escape-sequences`; callers strip them before showing the text.
 */
export const fetchJobLog = (operation: string, repo: Repo, run: CheckRun) =>
  Effect.flatMap(Gh, (gh) => gh.run(operation, ["api", "--allow-escape-sequences", `${base(repo)}/actions/jobs/${run.id}/logs`]))

const MergeStateJson = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({
      pullRequest: Schema.NullOr(Schema.Struct({
        mergeable: Schema.String,
        mergeStateStatus: Schema.String,
        autoMergeRequest: Schema.NullOr(Schema.Struct({ enabledAt: Schema.NullOr(Schema.String), mergeMethod: Schema.String })),
        reviewThreads: Schema.Struct({ totalCount: Schema.Int, nodes: Schema.Array(Schema.Struct({ isResolved: Schema.Boolean })) })
      }))
    }))
  })
})

const MERGE_STATE_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      mergeable
      mergeStateStatus
      autoMergeRequest { enabledAt mergeMethod }
      reviewThreads(first: 100) { totalCount nodes { isResolved } }
    }
  }
}`

/** Whether and how a PR can merge, as GraphQL reports it. */
export interface MergeState {
  /** MERGEABLE, CONFLICTING or UNKNOWN (GitHub is still computing). */
  readonly mergeable: string
  /** BEHIND, BLOCKED, CLEAN, DIRTY, DRAFT, HAS_HOOKS, UNKNOWN or UNSTABLE. */
  readonly mergeStateStatus: string
  /** The merge method auto-merge will use; `undefined` when auto-merge is off. */
  readonly autoMergeMethod: string | undefined
  /** Unresolved threads among the first 100. */
  readonly unresolvedThreads: number
  /** True when the PR has more than 100 threads, so `unresolvedThreads` is a lower bound. */
  readonly isThreadCountPartial: boolean
}

/** `undefined` when the repository or PR is not there. */
export const fetchMergeState = (operation: string, repo: Repo, number: number) =>
  graphql(operation, MERGE_STATE_QUERY, { owner: repo.owner, repo: repo.name, number }, MergeStateJson).pipe(
    Effect.map((answer): MergeState | undefined => {
      const pr = answer.data.repository?.pullRequest
      if (pr === null || pr === undefined) return undefined
      return {
        mergeable: pr.mergeable,
        mergeStateStatus: pr.mergeStateStatus,
        autoMergeMethod: pr.autoMergeRequest?.mergeMethod,
        unresolvedThreads: pr.reviewThreads.nodes.filter((t) => !t.isResolved).length,
        isThreadCountPartial: pr.reviewThreads.totalCount > pr.reviewThreads.nodes.length
      }
    })
  )

const CompareJson = Schema.Struct({ behind_by: Schema.Int })

const refPath = (ref: string): string => encodeURIComponent(ref).replaceAll("%2F", "/")

/** How many commits the PR's head is behind its base; fails like any read, so callers may degrade it. */
export const fetchBehindBy = (operation: string, repo: Repo, pr: Pick<Pull, "baseRef" | "headRef" | "headOwner">) =>
  restGet(operation, `${base(repo)}/compare/${refPath(pr.baseRef)}...${encodeURIComponent(pr.headOwner ?? repo.owner)}:${refPath(pr.headRef)}`, CompareJson).pipe(
    Effect.map((compare) => compare.behind_by)
  )
