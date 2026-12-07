/** get_change: one changed file's diff, by the number list_changes printed. */
import { DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import { clip } from "../../paging.ts"
import { defineAction, NotFound, parseTarget, reply, requirePull, type Target } from "../action.ts"

/** The diff's share of the reply; the header takes the rest. */
const MAX_PATCH_BYTES = DEFAULT_MAX_BYTES - 2048

export default defineAction<Target & { readonly changeId: number }>({
  parse: (params) => {
    const target = parseTarget(params)
    if (Result.isFailure(target)) return Result.fail(target.failure)
    if (params.changeId === undefined) return Result.fail("changeId is required: the change number list_changes printed.")
    return Result.succeed({ ...target.success, changeId: params.changeId })
  },
  run: Effect.fn("github.get_change")(function*(request, call) {
    yield* requirePull(call, request)
    const changes = yield* Effect.flatMap(Reads, (reads) => reads.changes(call.repo, request.id))
    const change = changes.find((c) => c.id === request.changeId)
    if (change === undefined) {
      return yield* new NotFound({
        action: call.action,
        what: `change #${request.changeId} in ${slug(call.repo)}#${request.id}`,
        hint: `It has changes #1 to #${changes.length}; list_changes shows them.`
      })
    }
    const lines = [
      `# Change #${change.id} in ${slug(call.repo)}#${request.id}: ${change.filename}`,
      `${change.status}, +${change.additions} −${change.deletions}${change.previousFilename === undefined ? "" : `, renamed from ${change.previousFilename}`}`,
      ""
    ]
    if (change.patch === undefined) {
      lines.push("GitHub sends no diff for this file: it is binary, or too large. read_file with the PR's head branch as ref reads it.")
    } else {
      lines.push("```diff", clip(change.patch, MAX_PATCH_BYTES, "diff"), "```")
    }
    return reply(lines.join("\n"), { repo: slug(call.repo), number: request.id, changeId: change.id, file: change.filename })
  })
})
