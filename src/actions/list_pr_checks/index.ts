/** list_pr_checks: check runs on a PR's head commit, failures first. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchChecks, fetchPull, OUTCOME_ORDER } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, keyOf, parseTarget, perPageOf, reply, requirePull, startOf, type Target } from "../action.ts"

export default defineAction<Target & { readonly perPage: number }>({
  parse: (params) => Result.map(parseTarget(params), (target) => ({ ...target, perPage: perPageOf(params) })),
  run: Effect.fn("github.list_pr_checks")(function*(request, call) {
    yield* requirePull(call, request)
    const pr = yield* fetchPull(call.action, call.repo, request.id)
    const checks = yield* fetchChecks(call.action, call.repo, pr.headSha)
    const counts = OUTCOME_ORDER.map((o) => [o, checks.filter((c) => c.outcome === o).length] as const)
      .filter(([, n]) => n > 0)
      .map(([o, n]) => `${n} ${o}`)
      .join(", ")
    const key = keyOf(call, `#${request.id}`, pr.headSha)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: checks.length,
      items: checks.slice(position.shown, position.shown + request.perPage),
      header: (range) => [
        `# Checks on ${slug(call.repo)}#${request.id} at ${pr.headSha.slice(0, 7)}: ${checks.length}${counts === "" ? "" : ` (${counts})`}`,
        `${range}, failures first`
      ],
      line: (c) => `- ${c.outcome}: ${c.name} (${c.detail})${c.url === undefined ? "" : ` ${c.url}`}`,
      empty: `No check runs on ${slug(call.repo)}#${request.id} at ${pr.headSha.slice(0, 7)}.`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, headSha: pr.headSha, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
