/** pr_overview: a PR's state, branches, how it may be merged, latest review per reviewer, checks by outcome and its largest files. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { type Check, fetchBehindBy, fetchChecks, fetchMergeState, fetchPull, fetchReviewStates, type MergeState, OUTCOME_ORDER } from "../../github/pull.ts"
import { fetchMergePolicy, policyLine } from "../../github/mergePolicy.ts"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import { defineAction, parsePull, pullNumberOf, reply, who } from "../action.ts"

/** The overview lists this many files, largest first; list_changes has them all. */
const FILES_SHOWN = 20

export type Section = "files" | "reviews" | "checks"

interface OverviewRequest {
  readonly id: number | undefined
  readonly sections: ReadonlySet<Section>
}

export const checkSummary = (checks: ReadonlyArray<Check>): ReadonlyArray<string> => {
  if (checks.length === 0) return ["- No check runs."]
  const counts = OUTCOME_ORDER.map((outcome) => [outcome, checks.filter((c) => c.outcome === outcome).length] as const)
    .filter(([, n]) => n > 0)
    .map(([outcome, n]) => `${n} ${outcome}`)
  const failed = checks.filter((c) => c.outcome === "failed").map((c) => `- failed: ${c.name} (${c.detail})${c.url === undefined ? "" : ` ${c.url}`}`)
  return [`- ${counts.join(", ")}`, ...failed]
}

/** The merge-readiness lines of the overview: mergeability, distance behind the base, auto-merge, unresolved threads. */
export const stateLines = (merge: MergeState | undefined, behindBy: number | undefined): ReadonlyArray<string> => {
  const behind = behindBy === undefined ? "unknown" : String(behindBy)
  if (merge === undefined) return [`- mergeable: unknown · behind base: ${behind} · auto-merge: unknown · unresolved review threads: unknown`]
  const autoMerge = merge.autoMergeMethod === undefined ? "off" : `on (${merge.autoMergeMethod.toLowerCase()})`
  const unresolved = `${merge.isThreadCountPartial ? "at least " : ""}${merge.unresolvedThreads}`
  return [
    `- mergeable: ${merge.mergeable.toLowerCase()} (${merge.mergeStateStatus.toLowerCase()}) · behind base: ${behind}`,
    `- auto-merge: ${autoMerge} · unresolved review threads: ${unresolved}`
  ]
}

export default defineAction<OverviewRequest>({
  parse: (params) =>
    Result.map(parsePull(params), (target) => ({
      ...target,
      sections: new Set<Section>([
        ...(params.includeFiles === false ? [] : ["files" as const]),
        ...(params.includeReviews === false ? [] : ["reviews" as const]),
        ...(params.includeChecks === false ? [] : ["checks" as const])
      ])
    })),
  run: Effect.fn("github.pr_overview")(function*(request, call) {
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* fetchPull(call.action, call.repo, number)
    const reads = yield* Reads
    const [merge, behindBy, policy, reviews, checks, changes] = yield* Effect.all([
      fetchMergeState(call.action, call.repo, number),
      Effect.map(Effect.result(fetchBehindBy(call.action, call.repo, pr)), (r) => (Result.isFailure(r) ? undefined : r.success)),
      Effect.map(Effect.result(fetchMergePolicy(call.action, call.repo, number, pr.baseRef)), (r) => (Result.isFailure(r) ? undefined : r.success)),
      request.sections.has("reviews") ? Effect.map(fetchReviewStates(call.action, call.repo, number), (m) => [...m.entries()]) : Effect.succeed(undefined),
      request.sections.has("checks") ? fetchChecks(call.action, call.repo, pr.headSha) : Effect.succeed(undefined),
      request.sections.has("files") ? reads.changes(call.repo, number) : Effect.succeed(undefined)
    ], { concurrency: 6 })
    const lines = [
      `# ${slug(call.repo)}#${pr.number}: ${pr.title}`,
      "",
      `- ${pr.state}${pr.isDraft ? ", draft" : ""} · by ${who(pr.author)} · ${pr.url}`,
      `- ${pr.headRef} → ${pr.baseRef} at ${pr.headSha}`,
      `- Head SHA ${pr.headSha} is the expectedHeadSha for github_write merge_pr and review_pr approve.`,
      `- ${pr.changedFiles} files, +${pr.additions} −${pr.deletions}`,
      ...stateLines(merge, behindBy),
      policy === undefined ? "- merge with: unknown (could not read the merge settings or branch rules)" : policyLine(policy)
    ]
    if (reviews !== undefined) {
      lines.push("", "## Reviews (latest per reviewer)")
      lines.push(...(reviews.length === 0 ? ["- None yet."] : reviews.map(([login, state]) => `- @${login}: ${state.replaceAll("_", " ")}`)))
    }
    if (checks !== undefined) lines.push("", "## Checks", ...checkSummary(checks))
    if (changes !== undefined) {
      const largest = changes.toSorted((a, b) => b.additions + b.deletions - (a.additions + a.deletions)).slice(0, FILES_SHOWN)
      lines.push("", `## Files (${changes.length}${changes.length > FILES_SHOWN ? `, largest ${FILES_SHOWN}` : ""})`)
      lines.push(...largest.map((c) => `- change #${c.id}: ${c.filename} (${c.status}, +${c.additions} −${c.deletions})`))
      lines.push("", "get_change with changeId reads one file's diff; list_changes lists them all.")
    }
    return reply(lines.join("\n"), { repo: slug(call.repo),
      number: pr.number,
      state: pr.state,
      headSha: pr.headSha,
      expectedHeadSha: pr.headSha,
      mergeable: merge?.mergeable ?? null,
      mergeStateStatus: merge?.mergeStateStatus ?? null,
      behindBy: behindBy ?? null,
      isAutoMergeOn: merge === undefined ? null : merge.autoMergeMethod !== undefined,
      autoMergeMethod: merge?.autoMergeMethod ?? null,
      unresolvedThreads: merge?.unresolvedThreads ?? null,
      isUnresolvedThreadsLowerBound: merge?.isThreadCountPartial ?? null,
      allowedMergeMethods: policy?.allowed ?? null,
      defaultMergeMethod: policy?.defaultMethod ?? null,
      isMergeQueue: policy?.isQueue ?? null
    })
  })
})
