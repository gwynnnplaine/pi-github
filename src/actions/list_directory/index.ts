/** list_directory: a directory's entries, directories first. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchContents } from "../../github/content.ts"
import { slug } from "../../github/repo.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, keyOf, NotFound, perPageOf, reply, startOf } from "../action.ts"

interface DirectoryRequest {
  readonly path: string
  readonly ref: string | undefined
  readonly perPage: number
}

export default defineAction<DirectoryRequest>({
  parse: (params) => Result.succeed({ path: params.path?.trim().replace(/^\/+|\/+$/g, "") ?? "", ref: params.ref, perPage: perPageOf(params) }),
  run: Effect.fn("github.list_directory")(function*(request, call) {
    const contents = yield* fetchContents(call.action, call.repo, request.path, request.ref)
    const at = `${slug(call.repo)}/${request.path}${request.ref === undefined ? "" : `@${request.ref}`}`
    if (contents.kind !== "Directory") {
      return yield* new NotFound({ action: call.action, what: `a directory at ${at}`, hint: contents.kind === "File" ? "It is a file; read_file reads it." : `It is a ${contents.type}.` })
    }
    const entries = contents.entries.toSorted((a, b) => Number(b.type === "dir") - Number(a.type === "dir") || a.name.localeCompare(b.name))
    const key = keyOf(call, request.path || ".", request.ref)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: entries.length,
      items: entries.slice(position.shown, position.shown + request.perPage),
      header: (range) => [`# ${at || "."}: ${entries.length} entries`, range],
      line: (e) => (e.type === "dir" ? `- ${e.path}/` : `- ${e.path}${e.size === undefined ? "" : ` (${e.size} B)`}`),
      empty: `${at} is empty.`
    })
    return reply(out.text, { path: at, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
