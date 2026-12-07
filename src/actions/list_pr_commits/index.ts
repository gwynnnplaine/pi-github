/** list_pr_commits: a PR's commits, oldest first. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchCommits } from "../../github/pull.ts"
import { slug } from "../../github/repo.ts"
import { renderPage } from "../../paging.ts"
import { day, defineAction, keyOf, parseTarget, perPageOf, reply, requirePull, startOf, type Target } from "../action.ts"

export default defineAction<Target & { readonly perPage: number }>({
  parse: (params) => Result.map(parseTarget(params), (target) => ({ ...target, perPage: perPageOf(params) })),
  run: Effect.fn("github.list_pr_commits")(function*(request, call) {
    yield* requirePull(call, request)
    const commits = yield* fetchCommits(call.action, call.repo, request.id)
    const key = keyOf(call, `#${request.id}`)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: commits.length,
      items: commits.slice(position.shown, position.shown + request.perPage),
      header: (range) => [`# Commits in ${slug(call.repo)}#${request.id}: ${commits.length}`, `${range}, oldest first`],
      line: (c) => `- ${c.sha.slice(0, 7)} ${c.message.split("\n")[0] ?? ""} · @${c.author} · ${day(c.date)}`,
      footer: () => ["get_pr_commit with commitSha reads one commit's diff."],
      empty: `${slug(call.repo)}#${request.id} has no commits.`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
