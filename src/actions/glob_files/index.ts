/** glob_files: file paths matching a glob, from the repository's file tree at a ref. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchTree } from "../../github/content.ts"
import { slug } from "../../github/repo.ts"
import { globToRegExp } from "../../glob.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, keyOf, perPageOf, reply, startOf } from "../action.ts"

interface GlobRequest {
  readonly pattern: string
  readonly matcher: RegExp
  readonly ref: string | undefined
  readonly perPage: number
}

export default defineAction<GlobRequest>({
  parse: (params) => {
    const pattern = params.filePattern?.trim().replace(/^\/+/, "")
    if (pattern === undefined || pattern === "") return Result.fail("filePattern is required, such as `src/**/*.ts`.")
    return Result.succeed({ pattern, matcher: globToRegExp(pattern), ref: params.ref, perPage: perPageOf(params) })
  },
  run: Effect.fn("github.glob_files")(function*(request, call) {
    const tree = yield* fetchTree(call.action, call.repo, request.ref)
    const matched = tree.paths.filter((path) => request.matcher.test(path))
    const at = `${slug(call.repo)}${request.ref === undefined ? "" : `@${request.ref}`}`
    const key = keyOf(call, request.pattern, request.ref)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: matched.length,
      items: matched.slice(position.shown, position.shown + request.perPage),
      header: (range) => [`# Files in ${at} matching \`${request.pattern}\`: ${matched.length}`, range],
      line: (path) => `- ${path}`,
      footer: () => (tree.isTruncated ? ["GitHub cut the file tree short (over 100,000 entries), so some matches may be missing."] : []),
      empty: `No files in ${at} match \`${request.pattern}\`${tree.isTruncated ? " (GitHub cut the tree short; some files are missing)" : ""}.`
    })
    return reply(out.text, { repo: at, pattern: request.pattern, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
