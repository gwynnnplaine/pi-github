/**
 * A CI watch as a state machine: every read of a PR's head and checks goes
 * in, and the next state or the end of the watch comes out. Waking (GitHub
 * events or a timer) only decides when the next read happens; this read is the
 * one source of truth, so a missed or repeated event never changes a verdict.
 */
import type { Check } from "../github/pull.ts"

/** Between reads while polling, before any backoff. */
export const POLL_MS = 30_000

/** The longest wait between reads, polling with backoff or listening for events. */
export const MAX_WAIT_MS = 10 * 60_000

/** After a push GitHub lists no checks for a moment; before this has passed, "no checks" is not final. */
export const GRACE_MS = 3 * 60_000

/** A watch ends after this, still-running checks and all. */
export const MAX_WATCH_MS = 60 * 60_000

/** Failed reads in a row that end a watch. */
export const MAX_FAILURES = 5

/** One read: the PR's state and head commit, and every check run and commit status on that commit. */
export interface Snapshot {
  /** open, closed or merged. */
  readonly state: string
  readonly headSha: string
  readonly checks: ReadonlyArray<Check>
}

/**
 * Why a read failed. Transient: the network or GitHub's rate limit, the next
 * read may pass. Fatal: it will fail the same way again (no access, no PR).
 */
export interface ReadFailure {
  readonly kind: "Transient" | "Fatal"
  readonly message: string
}

/** How a watch ended. A watch stopped by Pi's shutdown has none: it resumes in the next session. */
export type Outcome =
  | { readonly kind: "Finished"; readonly headSha: string; readonly checks: ReadonlyArray<Check> }
  | { readonly kind: "NoChecks"; readonly headSha: string; readonly afterMs: number }
  | { readonly kind: "TimedOut"; readonly headSha: string; readonly running: ReadonlyArray<Check>; readonly afterMs: number }
  | { readonly kind: "Closed"; readonly state: string; readonly headSha: string }
  | { readonly kind: "Lost"; readonly reason: string }

export interface WatchState {
  /** Kept across a resume: MAX_WATCH_MS counts from here. */
  readonly startedAt: number
  readonly last: Snapshot | undefined
  /** When the watch first saw the head of `last`: GRACE_MS counts from here, so a push restarts it. */
  readonly headSince: number
  /** Failed reads in a row. */
  readonly failures: number
}

/** One read's result. */
export type Read =
  | { readonly kind: "Read"; readonly snapshot: Snapshot }
  | { readonly kind: "Failed"; readonly failure: ReadFailure }

/** What wakes a watch for its next read: GitHub's events, or a timer. */
export type Waker = "events" | "polling"

export type Step =
  | { readonly kind: "Continue"; readonly state: WatchState }
  | { readonly kind: "Finish"; readonly outcome: Outcome }

export const initialState = (startedAt: number): WatchState => ({ startedAt, last: undefined, headSince: startedAt, failures: 0 })

const isRunning = (check: Check): boolean => check.outcome === "running"

/** GitHub sends no event when a commit status changes, so only a timer sees this one settle. */
const isPendingStatus = (check: Check): boolean => check.kind === "status" && isRunning(check)

/**
 * The next state after one read at `now`. Inside the grace period no result
 * is final, since a check GitHub has not registered yet can still come; past
 * MAX_WATCH_MS every result is.
 */
export const step = (state: WatchState, read: Read, now: number): Step => {
  if (read.kind === "Failed") {
    const failures = state.failures + 1
    return read.failure.kind === "Fatal" || failures >= MAX_FAILURES
      ? { kind: "Finish", outcome: { kind: "Lost", reason: read.failure.message } }
      : { kind: "Continue", state: { ...state, failures } }
  }
  const { snapshot } = read
  if (snapshot.state !== "open") return { kind: "Finish", outcome: { kind: "Closed", state: snapshot.state, headSha: snapshot.headSha } }
  const isSameHead = state.last === undefined || state.last.headSha === snapshot.headSha
  const headSince = isSameHead ? state.headSince : now
  const isInGrace = now - headSince < GRACE_MS
  const isOverTime = now - state.startedAt >= MAX_WATCH_MS
  const isSettled = snapshot.checks.length > 0 && !snapshot.checks.some(isRunning)
  if (isSettled && (!isInGrace || isOverTime)) return { kind: "Finish", outcome: { kind: "Finished", headSha: snapshot.headSha, checks: snapshot.checks } }
  if (snapshot.checks.length === 0 && !isInGrace) {
    return { kind: "Finish", outcome: { kind: "NoChecks", headSha: snapshot.headSha, afterMs: now - headSince } }
  }
  if (isOverTime) {
    return { kind: "Finish", outcome: { kind: "TimedOut", headSha: snapshot.headSha, running: snapshot.checks.filter(isRunning), afterMs: now - state.startedAt } }
  }
  return { kind: "Continue", state: { ...state, last: snapshot, headSince, failures: 0 } }
}

/** How long to wait before the next read. */
export type Wait =
  /** Sleep this long, then read. */
  | { readonly kind: "Sleep"; readonly ms: number }
  /** Listen for GitHub events up to this long, then read whether one came or not. */
  | { readonly kind: "Listen"; readonly ms: number }

/**
 * The wait before the next read. Polling: POLL_MS, doubled per failed read
 * up to MAX_WAIT_MS, and POLL_MS while a commit status is pending, since no
 * event announces it. Events: until the grace period ends, when "no checks"
 * becomes final, else up to MAX_WAIT_MS as a safety net for a missed event.
 * Never past the end of the watch.
 */
export const waitAfter = (state: WatchState, waker: Waker, now: number): Wait => {
  const untilEnd = Math.max(1000, state.startedAt + MAX_WATCH_MS - now)
  if (waker === "polling" || state.failures > 0 || (state.last?.checks.some(isPendingStatus) ?? false)) {
    return { kind: "Sleep", ms: Math.min(POLL_MS * 2 ** state.failures, MAX_WAIT_MS, untilEnd) }
  }
  const untilGraceEnds = state.headSince + GRACE_MS - now
  const ms = untilGraceEnds > 0 ? untilGraceEnds + 1000 : MAX_WAIT_MS
  return { kind: "Listen", ms: Math.min(ms, untilEnd) }
}
