/** pr_overview: a PR's state, branches, latest review per reviewer, checks by outcome and its largest files. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { type Check, fetchChecks, fetchPull, fetchReviewStates, OUTCOME_ORDER } from "../../github/pull.ts"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import { defineAction, parseTarget, reply, requirePull, type Target, who } from "../action.ts"

/** The overview lists this many files, largest first; list_changes has them all. */
const FILES_SHOWN = 20

export type Section = "files" | "reviews" | "checks"

interface OverviewRequest extends Target {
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

export default defineAction<OverviewRequest>({
  parse: (params) =>
    Result.map(parseTarget(params), (target) => ({
      ...target,
      sections: new Set<Section>([
        ...(params.includeFiles === false ? [] : ["files" as const]),
        ...(params.includeReviews === false ? [] : ["reviews" as const]),
        ...(params.includeChecks === false ? [] : ["checks" as const])
      ])
    })),
  run: Effect.fn("github.pr_overview")(function*(request, call) {
    yield* requirePull(call, request)
    const pr = yield* fetchPull(call.action, call.repo, request.id)
    const reads = yield* Reads
    const [reviews, checks, changes] = yield* Effect.all([
      request.sections.has("reviews") ? Effect.map(fetchReviewStates(call.action, call.repo, request.id), (m) => [...m.entries()]) : Effect.succeed(undefined),
      request.sections.has("checks") ? fetchChecks(call.action, call.repo, pr.headSha) : Effect.succeed(undefined),
      request.sections.has("files") ? reads.changes(call.repo, request.id) : Effect.succeed(undefined)
    ], { concurrency: 3 })
    const lines = [
      `# ${slug(call.repo)}#${pr.number}: ${pr.title}`,
      "",
      `- ${pr.state}${pr.isDraft ? ", draft" : ""} · by ${who(pr.author)} · ${pr.url}`,
      `- ${pr.headRef} → ${pr.baseRef} at ${pr.headSha.slice(0, 7)}`,
      `- ${pr.changedFiles} files, +${pr.additions} −${pr.deletions}`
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
    return reply(lines.join("\n"), { repo: slug(call.repo), number: pr.number, state: pr.state, headSha: pr.headSha })
  })
})
