/**
 * How a PR may be merged: the methods its repository allows, narrowed by the
 * rules on its base branch, the method to use when none is named, and whether
 * merges go through a merge queue. Readable with read access, unlike the REST
 * repository settings, which GitHub shows to admins only.
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { graphql, restAll } from "./gh.ts"
import type { Repo } from "./repo.ts"

export type MergeMethod = "merge" | "squash" | "rebase"

const METHODS: ReadonlyArray<MergeMethod> = ["merge", "squash", "rebase"]

/** The repository's merge settings and the PR's queue flag, as GraphQL reports them. */
export interface MergeSettings {
  readonly isMergeAllowed: boolean
  readonly isSquashAllowed: boolean
  readonly isRebaseAllowed: boolean
  /** GitHub's suggested method for this user (MERGE, SQUASH or REBASE), the one its merge button starts on. */
  readonly viewerDefault: string | undefined
  readonly isAutoMergeAllowed: boolean
  readonly isBranchDeletedOnMerge: boolean
  /** The PR's base branch merges through a merge queue. */
  readonly isQueueEnabled: boolean
}

/** One active rule on a branch, from `GET /repos/{repo}/rules/branches/{branch}`. */
export interface BranchRule {
  readonly type: string
  readonly parameters?: { readonly allowed_merge_methods?: ReadonlyArray<string> | undefined } | undefined
}

export interface MergePolicy {
  /** In the order merge, squash, rebase. Empty when settings and rules leave nothing. */
  readonly allowed: ReadonlyArray<MergeMethod>
  /** GitHub's suggestion when allowed, else the first allowed; `undefined` exactly when `allowed` is empty. */
  readonly defaultMethod: MergeMethod | undefined
  /** A direct merge is refused; the PR joins the queue, which merges it with its own method. */
  readonly isQueue: boolean
  readonly isAutoMergeAllowed: boolean
  readonly isBranchDeletedOnMerge: boolean
  /** Why methods are missing, in plain words, for replies. */
  readonly limits: ReadonlyArray<string>
}

const isMethod = (value: string): value is MergeMethod => METHODS.some((m) => m === value)

export const policyOf = (settings: MergeSettings, rules: ReadonlyArray<BranchRule>): MergePolicy => {
  const bySettings: Record<MergeMethod, boolean> = { merge: settings.isMergeAllowed, squash: settings.isSquashAllowed, rebase: settings.isRebaseAllowed }
  const limits = METHODS.filter((m) => !bySettings[m]).map((m) => `repository settings turn off ${m === "merge" ? "merge commits" : m}`)
  let allowed = METHODS.filter((m) => bySettings[m])
  for (const rule of rules) {
    const methods = rule.parameters?.allowed_merge_methods
    if (rule.type === "pull_request" && methods !== undefined) {
      const ruled = methods.filter(isMethod)
      allowed = allowed.filter((m) => ruled.includes(m))
      if (ruled.length < METHODS.length) limits.push(`a branch rule allows only ${ruled.join(", ") || "no method"}`)
    }
    if (rule.type === "required_linear_history") {
      allowed = allowed.filter((m) => m !== "merge")
      limits.push("linear history is required, so no merge commits")
    }
  }
  const suggested = settings.viewerDefault?.toLowerCase() ?? ""
  return {
    allowed,
    defaultMethod: allowed.find((m) => m === suggested) ?? allowed[0],
    isQueue: settings.isQueueEnabled || rules.some((r) => r.type === "merge_queue"),
    isAutoMergeAllowed: settings.isAutoMergeAllowed,
    isBranchDeletedOnMerge: settings.isBranchDeletedOnMerge,
    limits: [...new Set(limits)]
  }
}

const yesNo = (value: boolean): string => (value ? "yes" : "no")

/** The policy as pr_overview shows it. */
export const policyLine = (policy: MergePolicy): string => {
  const methods = policy.allowed.length === 0 ? "nothing allowed" : policy.allowed.map((m) => (m === policy.defaultMethod ? `${m} (default)` : m)).join(", ")
  const line = `- merge with: ${methods} · merge queue: ${yesNo(policy.isQueue)} · auto-merge allowed: ${yesNo(policy.isAutoMergeAllowed)} · head branch deleted after merge: ${yesNo(policy.isBranchDeletedOnMerge)}`
  return policy.limits.length === 0 ? line : `${line}\n  (${policy.limits.join("; ")})`
}

const SettingsJson = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({
      mergeCommitAllowed: Schema.Boolean,
      squashMergeAllowed: Schema.Boolean,
      rebaseMergeAllowed: Schema.Boolean,
      viewerDefaultMergeMethod: Schema.NullOr(Schema.String),
      autoMergeAllowed: Schema.Boolean,
      deleteBranchOnMerge: Schema.Boolean,
      pullRequest: Schema.NullOr(Schema.Struct({ isMergeQueueEnabled: Schema.Boolean }))
    }))
  })
})

const SETTINGS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod autoMergeAllowed deleteBranchOnMerge
    pullRequest(number: $number) { isMergeQueueEnabled }
  }
}`

const Rule = Schema.Struct({
  type: Schema.String,
  parameters: Schema.optional(Schema.NullOr(Schema.Struct({ allowed_merge_methods: Schema.optional(Schema.Array(Schema.String)) })))
})

const refPath = (ref: string): string => encodeURIComponent(ref).replaceAll("%2F", "/")

/** Two reads in parallel: the settings (GraphQL) and the rules on `baseRef` (REST). */
export const fetchMergePolicy = (operation: string, repo: Repo, number: number, baseRef: string) =>
  Effect.all([
    graphql(operation, SETTINGS_QUERY, { owner: repo.owner, repo: repo.name, number }, SettingsJson),
    restAll(operation, `/repos/${repo.owner}/${repo.name}/rules/branches/${refPath(baseRef)}`, Rule)
  ], { concurrency: 2 }).pipe(
    Effect.map(([answer, rules]): MergePolicy | undefined => {
      const r = answer.data.repository
      if (r === null) return undefined
      return policyOf({
        isMergeAllowed: r.mergeCommitAllowed,
        isSquashAllowed: r.squashMergeAllowed,
        isRebaseAllowed: r.rebaseMergeAllowed,
        viewerDefault: r.viewerDefaultMergeMethod ?? undefined,
        isAutoMergeAllowed: r.autoMergeAllowed,
        isBranchDeletedOnMerge: r.deleteBranchOnMerge,
        isQueueEnabled: r.pullRequest?.isMergeQueueEnabled ?? false
      }, rules.map((rule) => ({ type: rule.type, parameters: rule.parameters ?? undefined })))
    })
  )
