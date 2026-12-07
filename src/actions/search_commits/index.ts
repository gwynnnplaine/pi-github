/** search_commits: GitHub commit search in the repository, by words, author and date. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { searchCommits } from "../../github/content.ts"
import { slug } from "../../github/repo.ts"
import { renderPage, SEARCH_LIMIT } from "../../paging.ts"
import { day, defineAction, keyOf, perPageOf, reply, startOf } from "../action.ts"

interface CommitSearchRequest {
  readonly words: ReadonlyArray<string>
  readonly perPage: number
}

/** A GitHub date qualifier value: a date or date-time, no spaces. */
const DATE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/

export default defineAction<CommitSearchRequest>({
  parse: (params) => {
    const words: Array<string> = []
    const query = params.query?.trim()
    if (query !== undefined && query !== "") words.push(query)
    if (params.author !== undefined) words.push(`author:${params.author.replace(/^@/, "")}`)
    for (const [name, raw, op] of [["since", params.since, ">="], ["until", params.until, "<="]] as const) {
      if (raw === undefined) continue
      if (!DATE.test(raw)) return Result.fail(`${name} "${raw}" is not an ISO date or time, such as 2026-12-01.`)
      words.push(`author-date:${op}${raw}`)
    }
    if (words.length === 0) return Result.fail("pass at least one of query, author, since or until.")
    return Result.succeed({ words, perPage: perPageOf(params) })
  },
  run: Effect.fn("github.search_commits")(function*(request, call) {
    const q = [...request.words, `repo:${slug(call.repo)}`, "sort:author-date-desc"].join(" ")
    const key = keyOf(call, q)
    const position = yield* startOf(call, key)
    const found = yield* searchCommits(call.action, q, position.shown, request.perPage)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: found.total,
      reachable: SEARCH_LIMIT,
      items: found.items,
      header: (range) => [`# Commits matching \`${q}\`: ${found.total}`, `${range}, newest first`],
      line: (c) => `- ${c.sha.slice(0, 7)} ${c.message} · ${c.author} · ${day(c.date)}`,
      empty: `No commits in ${slug(call.repo)} match \`${request.words.join(" ")}\`. GitHub searches the default branch only.`
    })
    return reply(out.text, { query: q, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
