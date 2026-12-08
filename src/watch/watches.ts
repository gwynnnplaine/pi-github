/**
 * Background CI watches. Each runs in its own fiber, owned by the extension's
 * runtime rather than the tool call that started it, so the call returns at
 * once and Pi's shutdown interrupts every watch. A finished watch messages the
 * agent and starts a turn; the session records each start and end, so a
 * reload resumes the watches that had not ended.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FiberMap from "effect/FiberMap"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { PiApi } from "../effect/program.ts"
import { checkLogs } from "../github/checkLogs.ts"
import { Gh, GhFailed, type UnexpectedResponse } from "../github/gh.ts"
import { fetchChecks, fetchPull } from "../github/pull.ts"
import type { Repo } from "../github/repo.ts"
import { ENTRY, MESSAGE } from "./names.ts"
import { initialState, POLL_MS, type Read, type ReadFailure, step, waitAfter, type Waker, type WatchState } from "./machine.ts"
import { failedOf, keyOf, reportOf, type Target, verdictOf } from "./report.ts"

/** Watches running at once; each costs a gh process or a read every POLL_MS. */
export const MAX_WATCHES = 5

/** Lines of each failed log in the report. */
const REPORT_TAIL_LINES = 80

/** What wakes a watch early: a check suite completing, a push, and the PR closing or merging. */
const EVENTS = [
  "com.github.pull_request.check_suite.status.changed.v1",
  "com.github.pull_request.head.changed.v1",
  "com.github.pull_request.state.changed.v1"
].join(",")

/** `gh event listen` exits with this when its `--timeout` passes with no event. */
const LISTEN_TIMED_OUT = 8

/** gh's answer when the account has no Event Streams access, or gh predates `gh event`. */
const EVENTS_UNAVAILABLE = /not enabled for this account|event subscriptions are in preview|unknown command "event"/i

const Entry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("start"), repo: Schema.String, number: Schema.Int, url: Schema.String, startedAt: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("end"), repo: Schema.String, number: Schema.Int })
])

type Entry = typeof Entry.Type

const decodeEntry = Schema.decodeUnknownResult(Entry)

/** The watches a session's entries leave open: started, and not ended since. */
export const openWatches = (data: ReadonlyArray<unknown>): ReadonlyArray<Target & { readonly startedAt: number }> => {
  const open = new Map<string, Target & { readonly startedAt: number }>()
  for (const entry of data.flatMap((d): ReadonlyArray<Entry> => Result.match(decodeEntry(d), { onFailure: () => [], onSuccess: (e) => [e] }))) {
    if (entry.kind === "start") open.set(keyOf(entry), { repo: entry.repo, number: entry.number, url: entry.url, startedAt: entry.startedAt })
    else open.delete(keyOf(entry))
  }
  return [...open.values()]
}

/** Where a watch reports: the session and the agent. The seam tests replace. */
export class WatchSink extends Context.Service<WatchSink, {
  readonly record: (entry: Entry) => Effect.Effect<void>
  /** Shows `text` to the user and starts an agent turn with it (a follow-up if one is running). */
  readonly send: (text: string, details: Readonly<Record<string, unknown>>) => Effect.Effect<void>
}>()("github/WatchSink") {
  static readonly fromPi = (pi: ExtensionAPI) =>
    WatchSink.of({
      record: (entry) => Effect.sync(() => pi.appendEntry(ENTRY, entry)),
      send: (text, details) =>
        Effect.sync(() => pi.sendMessage({ customType: MESSAGE, content: text, display: true, details }, { triggerTurn: true, deliverAs: "followUp" }))
    })

  static readonly layer = Layer.effect(WatchSink, Effect.map(PiApi, WatchSink.fromPi))
}

const OPERATION = "watch_checks"

const repoOf = (target: Target): Repo => {
  const [owner = "", name = ""] = target.repo.split("/")
  return { owner, name }
}

const failureOf = (error: GhFailed | UnexpectedResponse): ReadFailure => {
  if (!(error instanceof GhFailed)) return { kind: "Fatal", message: error.message }
  const isRateLimited = /rate limit/i.test(error.stderr)
  const isDenied = !isRateLimited && (error.isNotFound || /HTTP 40[13]|gh auth login|bad credentials/i.test(error.stderr))
  return { kind: isDenied ? "Fatal" : "Transient", message: error.message }
}

/** The PR's state and head, then the checks on that head: two or more REST requests. */
const readOnce = (target: Target) =>
  Effect.gen(function*() {
    const repo = repoOf(target)
    const pr = yield* fetchPull(OPERATION, repo, target.number)
    const checks = pr.state === "open" ? yield* fetchChecks(OPERATION, repo, pr.headSha) : []
    return { kind: "Read", snapshot: { state: pr.state, headSha: pr.headSha, checks } } satisfies Read
  }).pipe(Effect.catch((error) => Effect.succeed<Read>({ kind: "Failed", failure: failureOf(error) })))

type Woke =
  | { readonly kind: "Event" }
  | { readonly kind: "Quiet" }
  | { readonly kind: "Unavailable"; readonly reason: string; readonly scope: "account" | "watch" }

/** Waits up to `ms` for one of EVENTS on the PR through `gh event listen`. */
const listen = (target: Target, ms: number) =>
  Effect.flatMap(Gh, (gh) =>
    gh.run(OPERATION, ["event", "listen", "--resource", target.url, "--event", EVENTS, "--timeout", `${Math.ceil(ms / 1000)}s`], "read", ms + 30_000)
  ).pipe(
    Effect.as<Woke>({ kind: "Event" }),
    Effect.catch((error): Effect.Effect<Woke> => {
      if (error.code === LISTEN_TIMED_OUT || error.isKilled) return Effect.succeed({ kind: "Quiet" })
      const scope = EVENTS_UNAVAILABLE.test(error.stderr) ? "account" : "watch"
      return Effect.succeed({ kind: "Unavailable", reason: error.stderr.trim().split("\n")[0] ?? error.message, scope })
    })
  )

/** What new watches will use: `untried` until gh has answered a first `gh event listen`. */
export type KnownWaker = Waker | "untried"

/** What starting a watch did. */
export type StartResult =
  | { readonly kind: "Started"; readonly waker: KnownWaker }
  | { readonly kind: "AlreadyWatching"; readonly waker: KnownWaker }
  /** MAX_WATCHES are running; `watching` names them. */
  | { readonly kind: "Full"; readonly watching: ReadonlyArray<string> }

export class Watches extends Context.Service<Watches, {
  /** Starts watching `target` in the background unless it is already watched; returns at once. */
  readonly start: (target: Target) => Effect.Effect<StartResult>
  /** Restarts the watches a session's custom entries (of type ENTRY) leave open; answers how many. */
  readonly resume: (data: ReadonlyArray<unknown>) => Effect.Effect<number>
}>()("github/Watches") {
  /** New watches listen for events until gh answers that the account has none; then every watch polls. */
  static readonly make = Effect.gen(function*() {
    const fibers = yield* FiberMap.make<string>()
    const waker = yield* Ref.make<KnownWaker>("untried")
    const gh = yield* Gh
    const sink = yield* WatchSink

    const watch = Effect.fn("github.watch")(function*(target: Target, startedAt: number) {
      yield* Effect.annotateCurrentSpan({ "github.watch": keyOf(target) })
      let state: WatchState = initialState(startedAt)
      let current: Waker = (yield* Ref.get(waker)) === "polling" ? "polling" : "events"
      let fallback: string | undefined
      let reads = 0
      for (;;) {
        const read = yield* readOnce(target)
        reads += 1
        const now = yield* Clock.currentTimeMillis
        const next = step(state, read, now)
        if (next.kind === "Finish") {
          const failed = failedOf(next.outcome)
          const logs = failed.length === 0
            ? undefined
            : (yield* checkLogs(OPERATION, repoOf(target), "## Failed check logs", failed, REPORT_TAIL_LINES)).text
          const run = { reads, elapsedMs: now - startedAt, waker: current, fallback }
          const verdict = verdictOf(next.outcome)
          yield* Effect.annotateCurrentSpan({ "github.watch.reads": reads, "github.watch.waker": current, "github.watch.verdict": verdict })
          yield* sink.record({ kind: "end", repo: target.repo, number: target.number })
          yield* sink.send(reportOf(target, next.outcome, run, logs), { repo: target.repo, number: target.number, verdict, reads, waker: current })
          return
        }
        state = next.state
        const wait = waitAfter(state, current, now)
        if (wait.kind === "Sleep") {
          yield* Effect.sleep(wait.ms)
          continue
        }
        const woke = yield* listen(target, wait.ms)
        if (woke.kind !== "Unavailable") yield* Ref.update(waker, (known) => (known === "untried" ? "events" : known))
        if (woke.kind === "Unavailable") {
          current = "polling"
          fallback = woke.reason
          if (woke.scope === "account") yield* Ref.set(waker, "polling")
          yield* Effect.sleep(POLL_MS)
        }
      }
    }, Effect.provideService(Gh, gh))

    const launch = (target: Target, startedAt: number) => FiberMap.run(fibers, keyOf(target), watch(target, startedAt), { onlyIfMissing: true })

    return Watches.of({
      start: Effect.fn("github.watch_start")(function*(target) {
        const current = yield* Ref.get(waker)
        if (yield* FiberMap.has(fibers, keyOf(target))) return { kind: "AlreadyWatching", waker: current } satisfies StartResult
        const size = yield* FiberMap.size(fibers)
        if (size >= MAX_WATCHES) {
          return { kind: "Full", watching: Array.from(fibers, ([key]) => key) } satisfies StartResult
        }
        const startedAt = yield* Clock.currentTimeMillis
        yield* sink.record({ kind: "start", repo: target.repo, number: target.number, url: target.url, startedAt })
        yield* launch(target, startedAt)
        return { kind: "Started", waker: current } satisfies StartResult
      }),
      resume: (data) =>
        Effect.forEach(openWatches(data).slice(0, MAX_WATCHES), (open) => launch(open, open.startedAt), { discard: true }).pipe(
          Effect.as(Math.min(openWatches(data).length, MAX_WATCHES))
        )
    })
  })

  static readonly layer = Layer.effect(Watches, Watches.make)
}
