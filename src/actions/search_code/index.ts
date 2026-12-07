/** search_code: GitHub code search in the repository, with matching fragments. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { searchCode } from "../../github/content.ts"
import { slug } from "../../github/repo.ts"
import { renderPage, SEARCH_LIMIT } from "../../paging.ts"
import { defineAction, keyOf, perPageOf, reply, startOf } from "../action.ts"

/** Fragments shown per file; GitHub sends a few, each a short window around a match. */
const FRAGMENTS = 2

interface CodeRequest {
  readonly query: string
  readonly path: string | undefined
  readonly perPage: number
}

export default defineAction<CodeRequest>({
  parse: (params) => {
    const query = params.query?.trim()
    if (query === undefined || query === "") return Result.fail("query is required: the code to search for.")
    const path = params.path?.trim()
    return Result.succeed({ query, path: path === undefined || path === "" ? undefined : path, perPage: perPageOf(params) })
  },
  run: Effect.fn("github.search_code")(function*(request, call) {
    const q = [request.query, `repo:${slug(call.repo)}`, ...(request.path === undefined ? [] : [`path:${request.path}`])].join(" ")
    const key = keyOf(call, q)
    const position = yield* startOf(call, key)
    const found = yield* searchCode(call.action, q, position.shown, request.perPage)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: found.total,
      reachable: SEARCH_LIMIT,
      items: found.items,
      header: (range) => [`# Code matching \`${q}\`: ${found.total} files`, range],
      line: (hit) => [`- ${hit.path} ${hit.url}`, ...hit.fragments.slice(0, FRAGMENTS).map((f) => `  > ${f.replaceAll(/\s*\n\s*/g, " ⏎ ")}`)].join("\n"),
      footer: () => ["read_file with path reads a match in full."],
      empty: `No code in ${slug(call.repo)} matches \`${request.query}\`. GitHub indexes the default branch only.`
    })
    return reply(out.text, { query: q, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
