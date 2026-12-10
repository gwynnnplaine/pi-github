/**
 * The logs of failing checks as one markdown text: GitHub Actions logs cut to
 * the lines before their last error, every other app named with its link, all
 * within Pi's output limit. get_check_log and the CI watch report share it.
 */
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import type { Gh } from "./gh.ts"
import { type Check, type CheckRun, fetchJobLog, OUTCOME_ORDER } from "./pull.ts"
import type { Repo } from "./repo.ts"

/** The whole reply stays under this, below Pi's 50 KB output limit. */
const MAX_REPLY_BYTES = 45 * 1024

/** Leaves room for the notes a cut log adds. */
const SLACK_BYTES = 512

/** Fences, blank lines and the cut note around one log. */
const FRAME_BYTES = 128

const TIMESTAMP = /^(?:\uFEFF)?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/

const ESC = String.fromCodePoint(0x1b)
const BEL = String.fromCodePoint(0x07)

/** CSI sequences (colours, cursor moves), OSC sequences (titles, links), then any other control character but tab and newline, carriage returns included. */
const ESCAPES = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|[${ESC}${BEL}\\x00-\\x08\\x0b-\\x1f\\x7f]`, "g")

/** GitHub Actions marks the failing step's error lines with this; what follows the last one is post-job cleanup. */
const ERROR_MARK = "##[error]"

/**
 * The last `count` lines of a GitHub Actions log up to its last `##[error]`
 * line (all of it when there is none), each without terminal escape codes or
 * the ISO timestamp GitHub prefixes, plus a note counting the lines left out after.
 */
export const tailOf = (log: string, count: number): string => {
  const raw = log.replace(ESCAPES, "").split(/\r?\n/)
  if (raw.at(-1) === "") raw.pop()
  const lines = raw.map((line) => line.replace(TIMESTAMP, ""))
  const lastError = lines.findLastIndex((line) => line.startsWith(ERROR_MARK))
  const end = lastError === -1 ? lines.length : lastError + 1
  const after = lines.length - end
  const tail = lines.slice(0, end).slice(-count)
  return [...tail, ...(after === 0 ? [] : [`[${after} line${after === 1 ? "" : "s"} after the last ${ERROR_MARK}, the post-job cleanup, left out]`])].join("\n")
}

/** The end of `text` within `maxBytes`, starting at a line start when it had to cut. */
export const clipTail = (text: string, maxBytes: number): string => {
  const bytes = Buffer.from(text)
  if (bytes.length <= maxBytes) return text
  const kept = bytes.subarray(bytes.length - maxBytes).toString("utf8")
  const newline = kept.indexOf("\n")
  const whole = newline === -1 ? kept : kept.slice(newline + 1)
  return `[log cut to its last ${whole.length === 0 ? 0 : Buffer.byteLength(whole)} of ${bytes.length} bytes]\n${whole}`
}

/** Splits `total` bytes among texts of the given sizes: small ones keep what they need, the rest share the remainder equally. */
export const sharesOf = (sizes: ReadonlyArray<number>, total: number): ReadonlyArray<number> => {
  const order = sizes.map((size, index) => ({ size, index })).toSorted((a, b) => a.size - b.size)
  const shares = sizes.map(() => 0)
  let left = Math.max(0, total)
  order.forEach(({ size, index }, rank) => {
    const share = Math.min(size, Math.floor(left / (order.length - rank)))
    shares[index] = share
    left -= share
  })
  return shares
}

type Log =
  | { readonly kind: "Text"; readonly check: CheckRun; readonly text: string }
  | { readonly kind: "Unavailable"; readonly check: CheckRun; readonly reason: string }
  | { readonly kind: "NoLog"; readonly check: Check }

const whyNoLog = (check: Check): string => {
  switch (check.kind) {
    case "run":
      return check.app === undefined ? "GitHub does not name its app" : `it ran in ${check.app}`
    case "status":
      return "it is a commit status, which keeps no log on GitHub"
    default:
      return absurd(check)
  }
}

const lineOf = (l: Log): string => {
  switch (l.kind) {
    case "Text":
      return ""
    case "NoLog":
      return `No log from here: ${whyNoLog(l.check)}.${l.check.url === undefined ? "" : ` See ${l.check.url}`}`
    case "Unavailable":
      return `Log unavailable: ${l.reason}`
    default:
      return absurd(l)
  }
}

/** The log of a GitHub Actions check run; every other check says why it has none. */
const logOf = (operation: string, repo: Repo, check: Check, tailLines: number): Effect.Effect<Log, never, Gh> => {
  if (check.kind === "status" || check.app !== "github-actions") return Effect.succeed({ kind: "NoLog", check })
  return fetchJobLog(operation, repo, check).pipe(
    Effect.map((raw): Log => ({ kind: "Text", check, text: tailOf(raw, tailLines) })),
    Effect.catch((error): Effect.Effect<Log, never, Gh> => Effect.succeed({ kind: "Unavailable", check, reason: error.message }))
  )
}

const headingOf = (check: Check): string => `## ${check.name} (${check.detail})${check.url === undefined ? "" : ` ${check.url}`}`

/** How many checks of each outcome, worst first, such as `2 failed, 5 passed`. */
export const countsOf = (checks: ReadonlyArray<Check>): string =>
  OUTCOME_ORDER.map((o) => [o, checks.filter((c) => c.outcome === o).length] as const)
    .filter(([, n]) => n > 0)
    .map(([o, n]) => `${n} ${o}`)
    .join(", ")

/**
 * `title` then one section per check in `wanted`, the last `tailLines` of each
 * GitHub Actions log; never fails, a log it cannot read says why. `logged`
 * holds the checks whose log is in the text.
 */
export const checkLogs = Effect.fn("github.check_logs")(function*(operation: string, repo: Repo, title: string, wanted: ReadonlyArray<Check>, tailLines: number) {
    const logs = yield* Effect.forEach(wanted, (check) => logOf(operation, repo, check, tailLines), { concurrency: 4 })
    const fixed = logs.reduce((n, l) => n + Buffer.byteLength(headingOf(l.check)) + Buffer.byteLength(lineOf(l)) + FRAME_BYTES, Buffer.byteLength(title) + SLACK_BYTES)
    const shares = sharesOf(logs.map((l) => (l.kind === "Text" ? Buffer.byteLength(l.text) : 0)), MAX_REPLY_BYTES - fixed)
    const sections = logs.map((l, i): string =>
      l.kind === "Text" ? `${headingOf(l.check)}\n\`\`\`\n${clipTail(l.text, shares[i] ?? 0)}\n\`\`\`` : `${headingOf(l.check)}\n${lineOf(l)}`
    )
    const text = [title, ...sections].join("\n\n")
    return { text, logged: new Set<Check>(logs.flatMap((l) => (l.kind === "Text" ? [l.check] : []))) }
})
