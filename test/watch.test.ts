import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import { Gh, GhFailed } from "../src/github/gh.ts"
import { GRACE_MS, MAX_WATCH_MS, POLL_MS } from "../src/watch/machine.ts"
import type { Target } from "../src/watch/report.ts"
import { MAX_WATCHES, openWatches, Watches, WatchSink } from "../src/watch/watches.ts"

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
const TARGET: Target = { repo: "o/r", number: 2, url: "https://github.com/o/r/pull/2" }

const run = (id: number, name: string, conclusion: string | null) => ({
  id,
  app: { slug: "github-actions" },
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  html_url: `https://github.com/o/r/runs/${id}`,
  started_at: null,
  completed_at: null
})

/** A PR whose checks the test moves along, and a log of every gh call. */
interface World {
  state: string
  runs: Array<ReturnType<typeof run>>
  /** Commit statuses on the head, as the combined status lists them. */
  statuses: Array<{ readonly id: number; readonly context: string; readonly state: string; readonly description: string | null; readonly target_url: string | null }>
  /** What `gh event listen` does: wait for an event for this long, time out, or refuse. */
  listen: { readonly kind: "EventAfter"; readonly ms: number } | { readonly kind: "Refuse"; readonly stderr: string }
  readonly calls: Array<ReadonlyArray<string>>
}

const fail = (stderr: string, code = 1) => new GhFailed({ operation: "watch_checks", code, stderr, isKilled: false })

const ghOf = (world: World) =>
  Gh.of({
    run: (_operation, args) => {
      world.calls.push(args)
      const path = args.at(-1) ?? ""
      if (args[0] === "event") {
        if (world.listen.kind === "Refuse") return Effect.fail(fail(world.listen.stderr))
        const timeout = Number((args[args.indexOf("--timeout") + 1] ?? "0s").replace("s", "")) * 1000
        const { ms } = world.listen
        return ms <= timeout ? Effect.as(Effect.sleep(ms), "{}") : Effect.andThen(Effect.sleep(timeout), Effect.fail(fail("timed out", 8)))
      }
      if (path.endsWith("/pulls/2")) {
        return Effect.succeed(JSON.stringify({
          number: 2,
          title: "T",
          state: world.state === "merged" ? "closed" : world.state,
          merged: world.state === "merged",
          user: { login: "a" },
          html_url: TARGET.url,
          head: { ref: "f", sha: SHA, repo: { owner: { login: "o" } } },
          base: { ref: "main" }
        }))
      }
      if (path.includes("/check-runs")) return Effect.succeed(JSON.stringify([{ check_runs: world.runs }]))
      if (path.includes(`/commits/${SHA}/status`)) return Effect.succeed(JSON.stringify([{ statuses: world.statuses }]))
      if (path.endsWith("/logs")) return Effect.succeed("2026-01-01T00:00:00.0000000Z boom\n2026-01-01T00:00:00.0000000Z ##[error]tests failed\n")
      return Effect.fail(fail(`no route for ${args.join(" ")}`))
    }
  })

interface Sent {
  /** The kind of each session entry recorded. */
  readonly entries: Array<string>
  readonly messages: Array<{ readonly text: string; readonly details: Readonly<Record<string, unknown>> }>
}

const layerOf = (world: World, sent: Sent) =>
  Watches.layer.pipe(
    Layer.provide(Layer.succeed(Gh, ghOf(world))),
    Layer.provide(Layer.succeed(WatchSink, WatchSink.of({
      record: (entry) => Effect.sync(() => void sent.entries.push(entry.kind)),
      send: (text, details) => Effect.sync(() => void sent.messages.push({ text, details }))
    })))
  )

const worldOf = (listen: World["listen"]): World => ({ state: "open", runs: [run(11, "build", null)], statuses: [], listen, calls: [] })

const reads = (world: World) => world.calls.filter((args) => (args.at(-1) ?? "").endsWith("/pulls/2")).length

/** Moves the test clock a minute at a time, letting the watch fiber run between steps. */
const advance = (ms: number) =>
  Effect.forEach(Array.from({ length: Math.ceil(ms / 60_000) }), () => Effect.andThen(TestClock.adjust("1 minute"), Effect.yieldNow), { discard: true })

describe("Watches", () => {
  it.effect("wakes on GitHub events, reads after each, and reports the failed check with its log", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "EventAfter", ms: 4 * 60_000 })
      const sent: Sent = { entries: [], messages: [] }
      yield* Effect.gen(function*() {
        const watches = yield* Watches
        const started = yield* watches.start(TARGET)
        assert.deepStrictEqual(started, { kind: "Started", waker: "untried" })
        yield* advance(3 * 60_000)
        world.runs = [run(11, "build", "failure"), run(12, "lint", "success")]
        yield* advance(4 * 60_000)
        assert.deepStrictEqual(yield* watches.start({ ...TARGET, number: 3 }), { kind: "Started", waker: "events" })
      }).pipe(Effect.provide(layerOf(world, sent)))
      assert.lengthOf(sent.messages, 1)
      const [message] = sent.messages
      assert.include(message?.text, "CI failed on o/r#2 at a1b2c3d: 1 failed, 1 passed")
      assert.include(message?.text, "##[error]tests failed")
      assert.include(message?.text, "woken by GitHub events")
      assert.strictEqual(message?.details["verdict"], "failed")
      assert.isAtMost(reads(world), 4)
      assert.deepStrictEqual(sent.entries, ["start", "end", "start"])
    }))

  it.effect("falls back to polling for every watch when the account has no Event Streams", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "Refuse", stderr: "HTTP 403: Event subscriptions are not enabled for this account" })
      const sent: Sent = { entries: [], messages: [] }
      yield* Effect.gen(function*() {
        const watches = yield* Watches
        yield* watches.start(TARGET)
        yield* advance(GRACE_MS + 60_000)
        const second = yield* watches.start({ ...TARGET, number: 3, url: "https://github.com/o/r/pull/3" })
        assert.deepStrictEqual(second, { kind: "Started", waker: "polling" })
        world.runs = [run(11, "build", "success")]
        yield* advance(2 * POLL_MS)
      }).pipe(Effect.provide(layerOf(world, sent)))
      const listens = world.calls.filter((args) => args[0] === "event")
      assert.lengthOf(listens, 1)
      const report = sent.messages.find((m) => m.details["number"] === 2)
      assert.include(report?.text, "CI passed on o/r#2")
      assert.include(report?.text, "events unavailable: HTTP 403: Event subscriptions are not enabled for this account")
    }))

  it.effect("waits for a pending commit status and reports it failing, though every check run passed", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "EventAfter", ms: 2 * MAX_WATCH_MS })
      world.runs = [run(11, "build", "success")]
      world.statuses = [{ id: 4, context: "PR", state: "pending", description: null, target_url: "https://reports.example/PR=2" }]
      const sent: Sent = { entries: [], messages: [] }
      yield* Effect.gen(function*() {
        yield* (yield* Watches).start(TARGET)
        yield* advance(5 * 60_000)
        assert.lengthOf(sent.messages, 0)
        world.statuses = [{ ...world.statuses[0]!, state: "failure" }]
        yield* advance(60_000)
      }).pipe(Effect.provide(layerOf(world, sent)))
      assert.include(sent.messages[0]?.text, "CI failed on o/r#2 at a1b2c3d: 1 failed, 1 passed")
      assert.include(sent.messages[0]?.text, "## PR (commit status: failure) https://reports.example/PR=2")
    }))

  it.effect("ends when the PR is merged during the watch", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "EventAfter", ms: 60_000 })
      const sent: Sent = { entries: [], messages: [] }
      yield* Effect.gen(function*() {
        yield* (yield* Watches).start(TARGET)
        world.state = "merged"
        yield* advance(2 * 60_000)
      }).pipe(Effect.provide(layerOf(world, sent)))
      assert.include(sent.messages[0]?.text, "o/r#2 was merged during the watch")
    }))

  it.effect("times out after MAX_WATCH_MS with the running checks named", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "EventAfter", ms: 2 * MAX_WATCH_MS })
      const sent: Sent = { entries: [], messages: [] }
      yield* Effect.gen(function*() {
        yield* (yield* Watches).start(TARGET)
        yield* advance(MAX_WATCH_MS + 60_000)
      }).pipe(Effect.provide(layerOf(world, sent)))
      assert.include(sent.messages[0]?.text, "with 1 still running: build")
      assert.isAtMost(reads(world), 9)
    }))

  it.effect("starts a PR once, and at most MAX_WATCHES at a time", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "EventAfter", ms: 2 * MAX_WATCH_MS })
      const sent: Sent = { entries: [], messages: [] }
      yield* Effect.gen(function*() {
        const watches = yield* Watches
        for (let n = 1; n <= MAX_WATCHES; n++) yield* watches.start({ ...TARGET, number: n })
        assert.strictEqual((yield* watches.start({ ...TARGET, number: 1 })).kind, "AlreadyWatching")
        const full = yield* watches.start({ ...TARGET, number: 99 })
        assert.strictEqual(full.kind, "Full")
        assert.lengthOf(full.kind === "Full" ? full.watching : [], MAX_WATCHES)
      }).pipe(Effect.provide(layerOf(world, sent)))
    }))

  it.effect("stops every watch, without a report, when the runtime closes", () =>
    Effect.gen(function*() {
      const world = worldOf({ kind: "EventAfter", ms: 2 * MAX_WATCH_MS })
      const sent: Sent = { entries: [], messages: [] }
      const fiber = yield* Effect.gen(function*() {
        yield* (yield* Watches).start(TARGET)
        yield* Effect.never
      }).pipe(Effect.provide(layerOf(world, sent)), Effect.forkChild)
      yield* advance(60_000)
      yield* Fiber.interrupt(fiber)
      yield* advance(MAX_WATCH_MS)
      assert.lengthOf(sent.messages, 0)
      assert.deepStrictEqual(sent.entries, ["start"])
    }))
})

const start = (number: number, startedAt: number) => ({ kind: "start", repo: "o/r", number, url: `u${number}`, startedAt })

describe("openWatches", () => {
  it("keeps the watches started and not ended since, and skips entries it cannot read", () => {
    const open = openWatches([start(1, 10), start(2, 20), { kind: "end", repo: "o/r", number: 1 }, { kind: "bogus" }, start(1, 30)])
    assert.deepStrictEqual(open, [
      { repo: "o/r", number: 2, url: "u2", startedAt: 20 },
      { repo: "o/r", number: 1, url: "u1", startedAt: 30 }
    ])
  })
})
