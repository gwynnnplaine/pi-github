/**
 * format: an issue, PR or discussion as chronological markdown, a page of
 * entries at a time, with images replaced by ids download_image takes.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { collectImages, imagesIn, tagImages } from "../../github/images.ts"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import type { Entry } from "../../github/thread.ts"
import { clip, renderPage } from "../../paging.ts"
import type { EntryKind } from "../../spec.ts"
import { day, defineAction, entityOf, keyOf, parseTarget, parseTime, perPageOf, reply, startOf, type Target, who } from "../action.ts"

/** One entry's body is cut here, so a single huge comment cannot fill the reply. */
const MAX_BODY_BYTES = 20 * 1024

export interface Filters {
  readonly author: string | undefined
  readonly kind: EntryKind | undefined
  readonly since: number | undefined
  readonly until: number | undefined
  readonly contains: string | undefined
}

interface FormatRequest extends Target {
  readonly filters: Filters
  readonly perPage: number
}

export const matches = (filters: Filters) => (entry: Entry): boolean => {
  if (filters.author !== undefined && entry.author?.toLowerCase() !== filters.author) return false
  if (filters.kind !== undefined && entry.kind !== filters.kind) return false
  if (filters.contains !== undefined && !entry.body.toLowerCase().includes(filters.contains)) return false
  const at = Date.parse(entry.createdAt)
  if (filters.since !== undefined && !(at >= filters.since)) return false
  if (filters.until !== undefined && !(at <= filters.until)) return false
  return true
}

const LABEL: { readonly [K in EntryKind]: string } = {
  issue: "Issue",
  pull_request: "Pull request",
  discussion: "Discussion",
  issue_comment: "Comment",
  review: "Review",
  review_comment: "Review comment",
  discussion_comment: "Comment",
  discussion_reply: "Reply"
}

export default defineAction<FormatRequest>({
  parse: (params) => {
    const target = parseTarget(params)
    const since = parseTime("since", params.since)
    const until = parseTime("until", params.until)
    if (Result.isFailure(target)) return Result.fail(target.failure)
    if (Result.isFailure(since)) return Result.fail(since.failure)
    if (Result.isFailure(until)) return Result.fail(until.failure)
    return Result.succeed({
      ...target.success,
      perPage: perPageOf(params),
      filters: {
        author: params.author?.replace(/^@/, "").toLowerCase(),
        kind: params.kind,
        since: since.success,
        until: until.success,
        contains: params.contains?.toLowerCase()
      }
    })
  },
  run: Effect.fn("github.format")(function*(request, call) {
    const entity = yield* entityOf(call, request)
    const thread = yield* Effect.flatMap(Reads, (reads) => reads.thread(call.repo, entity, request.id))
    const { filters } = request
    const entries = thread.entries.filter(matches(filters))
    const isFiltered = entries.length !== thread.entries.length
    const key = keyOf(call, `#${request.id}`, filters.author, filters.kind, call.params.since, call.params.until, filters.contains)
    const position = yield* startOf(call, key)
    const images = collectImages(thread.entries)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: entries.length,
      items: entries.slice(position.shown, position.shown + request.perPage),
      header: (range) => [
        `# ${slug(call.repo)}#${thread.number}: ${thread.title}`,
        `${entity === "pr" ? "Pull request" : entity === "issue" ? "Issue" : "Discussion"} · ${thread.state} · ${thread.url}`,
        `Entries ${range}${isFiltered ? ` (filtered from ${thread.entries.length})` : ""}`
      ],
      line: (entry, index) => {
        const state = entry.reviewState === undefined ? "" : ` (${entry.reviewState.replaceAll("_", " ")})`
        const where = entry.location === undefined ? "" : ` on ${entry.location}`
        const body = clip(tagImages(entry.body, images), MAX_BODY_BYTES, "body")
        return `## ${index + 1}. ${LABEL[entry.kind]}${state}${where} · ${who(entry.author)} · ${day(entry.createdAt)}\n\n${body || "_No text._"}\n`
      },
      footer: (shown) => {
        const urls = new Set(shown.flatMap((entry) => imagesIn(entry.body).map((image) => image.url)))
        const here = images.filter((image) => urls.has(image.url))
        const lines = here.map((image) => `- image #${image.id}: ${image.url}`)
        if (lines.length > 0) lines.unshift("Images on this page (download_image with imageId):")
        if (entity === "pr") lines.push("This is a pull request: list_changes and get_change read its diff, pr_overview its status.")
        return lines
      },
      empty: isFiltered
        ? `No entries in ${slug(call.repo)}#${request.id} match the filters (of ${thread.entries.length}).`
        : `${slug(call.repo)}#${request.id} has no entries.`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, entity, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
