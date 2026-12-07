/**
 * read_file: a file's lines, numbered, from startLine to endLine or as far as
 * fits Pi's output limit; when cut, the reply names the next startLine.
 */
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize } from "@earendil-works/pi-coding-agent"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { fetchContents } from "../../github/content.ts"
import { slug } from "../../github/repo.ts"
import { defineAction, NotFound, reply } from "../action.ts"

interface ReadRequest {
  readonly path: string
  readonly ref: string | undefined
  readonly start: number
  readonly end: number | undefined
}

export interface Slice {
  readonly text: string
  /** The line after the last one shown; `undefined` when the slice reached `end` or the end of the file. */
  readonly next: number | undefined
  readonly total: number
}

/** Lines `start` to `end` (1-based, inclusive), numbered, within `maxLines` and `maxBytes`. */
export const sliceLines = (
  content: string,
  start: number,
  end: number | undefined,
  maxLines: number = DEFAULT_MAX_LINES,
  maxBytes: number = DEFAULT_MAX_BYTES - 1024
): Slice => {
  const lines = content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n")
  const last = Math.min(end ?? lines.length, lines.length)
  const out: Array<string> = []
  let bytes = 0
  let n = start
  for (; n <= last && out.length < maxLines; n++) {
    const line = `${n}: ${lines[n - 1] ?? ""}`
    const size = Buffer.byteLength(line) + 1
    if (bytes + size > maxBytes && out.length > 0) break
    out.push(line)
    bytes += size
  }
  return { text: out.join("\n"), next: n <= last ? n : undefined, total: lines.length }
}

export default defineAction<ReadRequest>({
  parse: (params) => {
    const path = params.path?.trim().replace(/^\/+/, "") ?? ""
    if (path === "") return Result.fail("path is required: the file's path from the repository root.")
    const start = params.startLine ?? 1
    if (params.endLine !== undefined && params.endLine < start) return Result.fail(`endLine ${params.endLine} is before startLine ${start}.`)
    return Result.succeed({ path, ref: params.ref, start, end: params.endLine })
  },
  run: Effect.fn("github.read_file")(function*(request, call) {
    const contents = yield* fetchContents(call.action, call.repo, request.path, request.ref)
    const at = `${slug(call.repo)}/${request.path}${request.ref === undefined ? "" : `@${request.ref}`}`
    switch (contents.kind) {
      case "Directory":
        return yield* new NotFound({ action: call.action, what: `a file at ${at}`, hint: "It is a directory; list_directory lists it." })
      case "Other":
        return yield* new NotFound({ action: call.action, what: `a file at ${at}`, hint: `It is a ${contents.type}, not a file.` })
      case "File":
        break
    }
    if (contents.text === undefined) {
      return yield* new NotFound({
        action: call.action,
        what: `the content of ${at}`,
        hint: `GitHub sends content only for files up to 1 MB; this one is ${formatSize(contents.size)}. Clone the repository to read it.`
      })
    }
    const slice = sliceLines(contents.text, request.start, request.end)
    if (request.start > slice.total) {
      return reply(`${at} has ${slice.total} lines; startLine ${request.start} is past the end.`, { file: at, total: slice.total })
    }
    const lines = [`# ${at} (${slice.total} lines)`, "", slice.text]
    if (slice.next !== undefined) lines.push("", `Cut to fit the reply. Continue with startLine ${slice.next}.`)
    return reply(lines.join("\n"), { file: at, total: slice.total, next: slice.next })
  })
})
