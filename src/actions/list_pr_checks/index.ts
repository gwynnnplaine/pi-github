/** list_pr_checks: check runs and commit statuses on a PR's head commit, failures first. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchChecks, fetchPull, OUTCOME_ORDER } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, keyOf, parsePull, perPageOf, pullNumberOf, reply, startOf } from "../action.ts"

export default defineAction<{ readonly id: number | undefined; readonly perPage: number }>({
  parse: (params) => Result.map(parsePull(params), (target) => ({ ...target, perPage: perPageOf(params) })),
  run: Effect.fn("github.list_pr_checks")(function*(request, call) {
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* fetchPull(call.action, call.repo, number)
    const checks = yield* fetchChecks(call.action, call.repo, pr.headSha)
    const counts = OUTCOME_ORDER.map((o) => [o, checks.filter((c) => c.outcome === o).length] as const)
      .filter(([, n]) => n > 0)
      .map(([o, n]) => `${n} ${o}`)
      .join(", ")
    const key = keyOf(call, `#${number}`, pr.headSha)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: checks.length,
      items: checks.slice(position.shown, position.shown + request.perPage),
      header: (range) => [
        `# Checks on ${slug(call.repo)}#${number} at ${pr.headSha.slice(0, 7)}: ${checks.length}${counts === "" ? "" : ` (${counts})`}`,
        `${range}, failures first`
      ],
      line: (c) => `- ${c.outcome}: ${c.name} (${c.detail})${c.url === undefined ? "" : ` ${c.url}`}`,
      empty: `No checks or statuses on ${slug(call.repo)}#${number} at ${pr.headSha.slice(0, 7)}.`
    })
    return reply(out.text, { repo: slug(call.repo), number: number, headSha: pr.headSha, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
