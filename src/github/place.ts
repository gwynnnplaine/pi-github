/** Where a review comment sits in a PR's diff, as both `list_review_comments` and `format` print it. */

export interface DiffPlace {
  readonly path: string
  /** The last line in the current diff; `undefined` once the lines are gone from it (an outdated comment). */
  readonly line: number | undefined
  /** The first line of a multi-line comment; `undefined` for one line. */
  readonly startLine: number | undefined
  /** `line` and `startLine` in the diff the comment was written on. */
  readonly originalLine: number | undefined
  readonly originalStartLine: number | undefined
  /** `LEFT` is the old side of the diff. */
  readonly side: "LEFT" | "RIGHT" | undefined
}

const span = (start: number | undefined, end: number): string => (start === undefined || start === end ? `${end}` : `${start}-${end}`)

/**
 * `path:95` or `path:89-95`. An outdated comment shows its original lines,
 * marked `(original)`; one on the old side is marked `(old side)`, as
 * `review_pr` names it. A comment on the whole file is just `path`.
 */
export const placeOf = (place: DiffPlace): string => {
  const isCurrent = place.line !== undefined
  const end = place.line ?? place.originalLine
  if (end === undefined) return place.path
  const start = isCurrent ? place.startLine : place.originalStartLine
  const marks = [...(isCurrent ? [] : ["original"]), ...(place.side === "LEFT" ? ["old side"] : [])]
  return `${place.path}:${span(start, end)}${marks.length === 0 ? "" : ` (${marks.join(", ")})`}`
}
