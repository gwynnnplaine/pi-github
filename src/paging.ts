/**
 * One paging model for every list: an opaque cursor bound to the call that
 * printed it, the total in every reply, and pages that never skip or repeat
 * an item, even when Pi's 50 KB output limit moves items to the next page.
 */
import { DEFAULT_MAX_BYTES, formatSize } from "@earendil-works/pi-coding-agent"
import { absurd } from "effect/Function"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

/** GitHub search stops at this many results, whatever the total. */
export const SEARCH_LIMIT = 1000

/**
 * Where a page starts: GitHub's cursor (`undefined` before the first result
 * or for offset sources), how many results after it a previous reply already
 * showed (`skip`), and how many came before this page in all (`shown`).
 */
export interface Position {
  readonly after: string | undefined
  readonly skip: number
  readonly shown: number
}

export const START: Position = { after: undefined, skip: 0, shown: 0 }

/** A cursor as the model passes it back: a position bound to the call it came from. */
export interface Cursor extends Position {
  readonly key: string
}

const CursorJson = Schema.fromJsonString(Schema.Struct({
  v: Schema.Literal(2),
  key: Schema.String,
  after: Schema.NullOr(Schema.String),
  skip: Schema.Int,
  shown: Schema.Int
}))
const decodeCursorJson = Schema.decodeUnknownResult(CursorJson)

/** base64url JSON, so the model copies it whole and never edits it. */
export const encodeCursor = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify({ v: 2, key: cursor.key, after: cursor.after ?? null, skip: cursor.skip, shown: cursor.shown }))
    .toString("base64url")

const NOT_OURS = "cursor is not one this tool printed. Pass the cursor from the previous reply unchanged, or leave it out for the first page."

export const decodeCursor = (text: string): Result.Result<Cursor, string> =>
  Result.match(decodeCursorJson(Buffer.from(text, "base64url").toString("utf8")), {
    onFailure: () => Result.fail(NOT_OURS),
    onSuccess: (json) =>
      json.skip < 0 || json.shown < 0
        ? Result.fail(NOT_OURS)
        : Result.succeed({ key: json.key, after: json.after ?? undefined, skip: json.skip, shown: json.shown })
  })

/** Where a call's page starts: the beginning, or its cursor when that came from this same call (`key`). */
export const positionOf = (cursor: string | undefined, key: string): Result.Result<Position, string> => {
  if (cursor === undefined) return Result.succeed(START)
  const decoded = decodeCursor(cursor)
  if (Result.isFailure(decoded)) return decoded
  if (decoded.success.key !== key) {
    return Result.fail(
      `the cursor belongs to \`${decoded.success.key}\`, not \`${key}\`. Repeat the call with the same arguments, or leave cursor out to start over.`
    )
  }
  return Result.succeed(decoded.success)
}

/**
 * Where the rest of a list comes from. `Offset`: the source can start at any
 * index (a list already in memory, a REST search), so `items` begin at
 * `position.shown`. `Cursor`: GitHub's cursor, so `items` begin at
 * `position.after` and `next` is GitHub's cursor after the last one.
 */
export type Source =
  | { readonly kind: "Offset" }
  | { readonly kind: "Cursor"; readonly next: string | undefined }

export interface PageInput<A> {
  /** What the cursor is bound to: the action and every argument that shapes the list. */
  readonly key: string
  readonly perPage: number
  readonly position: Position
  readonly source: Source
  /** Results GitHub knows of; may exceed what it serves (`reachable`). */
  readonly total: number
  /** The most results the source serves: SEARCH_LIMIT for GitHub search, else `total`. */
  readonly reachable?: number
  readonly items: ReadonlyArray<A>
  /** The heading; `range` is like "21–40 of 279". */
  readonly header: (range: string) => ReadonlyArray<string>
  readonly line: (item: A, index: number) => string
  /** Lines after the items, given the items shown. */
  readonly footer?: (shown: ReadonlyArray<A>) => ReadonlyArray<string>
  /** The reply when the list is empty from the start. */
  readonly empty: string
  readonly maxBytes?: number
}

export interface Page {
  readonly text: string
  /** The cursor for the next page; `undefined` on the last page. */
  readonly cursor: string | undefined
  readonly shown: number
  readonly total: number
}

/**
 * The reply for one page. Takes `perPage` fresh items, then drops whole items
 * from the end until the text fits Pi's output limit; the cursor then points
 * at the first dropped item, so no item is ever skipped.
 */
export const renderPage = <A>(input: PageInput<A>): Page => {
  const { position, perPage, source, total } = input
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES
  const reachable = Math.min(total, input.reachable ?? total)
  const fresh = input.items.slice(position.skip, position.skip + perPage)
  if (fresh.length === 0) {
    const text = position.shown === 0 ? input.empty : `No more: all ${position.shown} were shown.`
    return { text, cursor: undefined, shown: 0, total }
  }

  const cursorAfter = (count: number): string | undefined => {
    const shown = position.shown + count
    const consumed = position.skip + count
    switch (source.kind) {
      case "Offset":
        return shown < reachable ? encodeCursor({ key: input.key, after: undefined, skip: 0, shown }) : undefined
      case "Cursor":
        if (consumed < input.items.length) return encodeCursor({ key: input.key, after: position.after, skip: consumed, shown })
        return source.next === undefined ? undefined : encodeCursor({ key: input.key, after: source.next, skip: 0, shown })
      default:
        return absurd(source)
    }
  }

  const build = (items: ReadonlyArray<A>, cursor: string | undefined, cut: number): string => {
    const last = position.shown + items.length
    const lines = [
      ...input.header(`${position.shown + 1}–${last} of ${total}`),
      "",
      ...items.map((item, i) => input.line(item, position.shown + i)),
      "",
      ...(input.footer?.(items) ?? [])
    ]
    if (cut > 0) lines.push(`${cut} more were moved to the next page, to stay under Pi's ${formatSize(maxBytes)} output limit.`)
    if (cursor !== undefined) {
      lines.push(`Next page: cursor "${cursor}"`)
    } else if (total > reachable && last >= reachable) {
      lines.push(`Last page GitHub serves: it stops at ${reachable} of ${total}. Narrow the query to reach the rest.`)
    } else {
      lines.push("Last page.")
    }
    return lines.join("\n")
  }

  for (let count = fresh.length; count > 1; count--) {
    const cursor = cursorAfter(count)
    const text = build(fresh.slice(0, count), cursor, fresh.length - count)
    if (Buffer.byteLength(text) <= maxBytes) return { text, cursor, shown: count, total }
  }
  const cursor = cursorAfter(1)
  return { text: build(fresh.slice(0, 1), cursor, fresh.length - 1), cursor, shown: 1, total }
}

/** Cuts one long text (a body, a patch) to `maxBytes`, keeping its start and saying how much was cut. */
export const clip = (text: string, maxBytes: number, what: string): string => {
  if (Buffer.byteLength(text) <= maxBytes) return text
  let end = Math.min(text.length, maxBytes)
  while (Buffer.byteLength(text.slice(0, end)) > maxBytes) end = Math.floor(end * 0.9)
  return `${text.slice(0, end)}\n[${what} cut at ${formatSize(maxBytes)} of ${formatSize(Buffer.byteLength(text))}]`
}
