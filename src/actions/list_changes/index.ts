/** list_changes: a PR's changed files, numbered for get_change. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import type { Change } from "../../github/pull.ts"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, keyOf, parseTarget, perPageOf, reply, requirePull, startOf, type Target } from "../action.ts"

export const changeLine = (c: Change): string => {
  const renamed = c.previousFilename === undefined ? "" : ` (from ${c.previousFilename})`
  const patch = c.patch === undefined ? ", no diff from GitHub" : ""
  return `- change #${c.id}: ${c.filename}${renamed} (${c.status}, +${c.additions} −${c.deletions}${patch})`
}

export default defineAction<Target & { readonly perPage: number }>({
  parse: (params) => Result.map(parseTarget(params), (target) => ({ ...target, perPage: perPageOf(params) })),
  run: Effect.fn("github.list_changes")(function*(request, call) {
    yield* requirePull(call, request)
    const changes = yield* Effect.flatMap(Reads, (reads) => reads.changes(call.repo, request.id))
    const key = keyOf(call, `#${request.id}`)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: changes.length,
      items: changes.slice(position.shown, position.shown + request.perPage),
      header: (range) => [`# Changed files in ${slug(call.repo)}#${request.id}: ${changes.length}`, range],
      line: changeLine,
      footer: () => ["get_change with changeId reads one file's diff."],
      empty: `${slug(call.repo)}#${request.id} changes no files.`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
