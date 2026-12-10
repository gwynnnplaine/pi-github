import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"
import type { Check, Outcome as CheckOutcome } from "../src/github/pull.ts"
import {
  GRACE_MS,
  initialState,
  MAX_FAILURES,
  MAX_WAIT_MS,
  MAX_WATCH_MS,
  POLL_MS,
  type Read,
  type Snapshot,
  step,
  waitAfter,
  type WatchState
} from "../src/watch/machine.ts"

const check = (name: string, outcome: CheckOutcome): Check => ({ kind: "run", id: name.length, app: "github-actions", name, outcome, detail: outcome, url: undefined })

const commitStatus = (name: string, outcome: CheckOutcome): Check => ({ kind: "status", name, outcome, detail: `commit status: ${outcome}`, url: undefined })

const read = (checks: ReadonlyArray<Check>, headSha = "aaa", state = "open"): Read => ({ kind: "Read", snapshot: { state, headSha, checks } })

const transient: Read = { kind: "Failed", failure: { kind: "Transient", message: "gh: timeout" } }

const continued = (state: WatchState, r: Read, now: number): WatchState => {
  const next = step(state, r, now)
  assert.strictEqual(next.kind, "Continue")
  return next.kind === "Continue" ? next.state : state
}

const outcomeOf = (state: WatchState, r: Read, now: number) => {
  const next = step(state, r, now)
  assert.strictEqual(next.kind, "Finish")
  return next.kind === "Finish" ? next.outcome : undefined
}

describe("step", () => {
  it("keeps waiting while a check runs", () => {
    const s = continued(initialState(0), read([check("build", "running")]), GRACE_MS + 1)
    assert.strictEqual(s.last?.headSha, "aaa")
  })

  it("does not finish inside the grace period, since a check may not be registered yet", () => {
    assert.strictEqual(step(initialState(0), read([check("lint", "passed")]), 1000).kind, "Continue")
    assert.strictEqual(step(initialState(0), read([]), GRACE_MS - 1).kind, "Continue")
  })

  it("finishes once no check runs after the grace period", () => {
    const outcome = outcomeOf(initialState(0), read([check("build", "failed"), check("lint", "passed")]), GRACE_MS)
    assert.deepStrictEqual(outcome, { kind: "Finished", headSha: "aaa", checks: [check("build", "failed"), check("lint", "passed")] })
  })

  it("reports no checks after the grace period of the current head", () => {
    assert.deepStrictEqual(outcomeOf(initialState(0), read([]), GRACE_MS), { kind: "NoChecks", headSha: "aaa", afterMs: GRACE_MS })
  })

  it("restarts the grace period when the head moves", () => {
    const seen = continued(initialState(0), read([check("build", "running")]), GRACE_MS + 10)
    const pushed = continued(seen, read([check("build", "passed")], "bbb"), GRACE_MS + 20)
    assert.strictEqual(pushed.headSince, GRACE_MS + 20)
    continued(pushed, read([check("build", "passed")], "bbb"), GRACE_MS + 30)
  })

  it("ends when the PR is merged or closed", () => {
    assert.deepStrictEqual(outcomeOf(initialState(0), read([], "aaa", "merged"), 5), { kind: "Closed", state: "merged", headSha: "aaa" })
  })

  it("times out with the checks still running", () => {
    const outcome = outcomeOf(initialState(0), read([check("e2e", "running"), check("lint", "passed")]), MAX_WATCH_MS)
    assert.deepStrictEqual(outcome, { kind: "TimedOut", headSha: "aaa", running: [check("e2e", "running")], afterMs: MAX_WATCH_MS })
  })

  it("retries transient failures and gives up after MAX_FAILURES in a row", () => {
    let s = initialState(0)
    for (let i = 1; i < MAX_FAILURES; i++) s = continued(s, transient, i)
    assert.strictEqual(s.failures, MAX_FAILURES - 1)
    assert.deepStrictEqual(outcomeOf(s, transient, 99), { kind: "Lost", reason: "gh: timeout" })
  })

  it("a good read clears the failure count", () => {
    const failed = continued(initialState(0), transient, 1)
    assert.strictEqual(continued(failed, read([check("b", "running")]), 2).failures, 0)
  })

  it("gives up at once on a fatal failure", () => {
    assert.deepStrictEqual(outcomeOf(initialState(0), { kind: "Failed", failure: { kind: "Fatal", message: "HTTP 404" } }, 1), { kind: "Lost", reason: "HTTP 404" })
  })

  const Outcomes = Schema.Array(Schema.Literals(["failed", "running", "passed", "skipped"]))
  const Time = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 * MAX_WATCH_MS }))

  it.prop("never calls a watch finished while a check still runs", [Outcomes, Time], ([outcomes, now]) => {
    const next = step(initialState(0), read(outcomes.map((o, i) => check(`c${i}`, o))), now)
    if (next.kind === "Finish" && next.outcome.kind === "Finished") {
      assert.isFalse(next.outcome.checks.some((c) => c.outcome === "running"))
    }
  })

  it.prop("never continues past the end of the watch after a good read", [Outcomes, Time], ([outcomes, now]) => {
    const next = step(initialState(0), read(outcomes.map((o, i) => check(`c${i}`, o))), now)
    if (now >= MAX_WATCH_MS) assert.strictEqual(next.kind, "Finish")
  })
})

describe("waitAfter", () => {
  const seen: Snapshot = { state: "open", headSha: "aaa", checks: [] }

  it("polls every POLL_MS, doubling per failed read up to MAX_WAIT_MS", () => {
    assert.deepStrictEqual(waitAfter(initialState(0), "polling", 0), { kind: "Sleep", ms: POLL_MS })
    assert.deepStrictEqual(waitAfter({ ...initialState(0), failures: 2 }, "polling", 0), { kind: "Sleep", ms: POLL_MS * 4 })
    assert.deepStrictEqual(waitAfter({ ...initialState(0), failures: 9 }, "events", 0), { kind: "Sleep", ms: MAX_WAIT_MS })
  })

  it("listens until the grace period ends, then up to MAX_WAIT_MS", () => {
    assert.deepStrictEqual(waitAfter({ ...initialState(0), last: seen }, "events", 60_000), { kind: "Listen", ms: GRACE_MS - 60_000 + 1000 })
    assert.deepStrictEqual(waitAfter({ ...initialState(0), last: seen }, "events", GRACE_MS), { kind: "Listen", ms: MAX_WAIT_MS })
  })

  it("polls while a commit status is pending, since GitHub sends no event when a status changes", () => {
    const pending: Snapshot = { ...seen, checks: [check("build", "passed"), commitStatus("PR", "running")] }
    assert.deepStrictEqual(waitAfter({ ...initialState(0), last: pending }, "events", GRACE_MS), { kind: "Sleep", ms: POLL_MS })
    const settled: Snapshot = { ...seen, checks: [check("build", "running"), commitStatus("PR", "passed")] }
    assert.deepStrictEqual(waitAfter({ ...initialState(0), last: settled }, "events", GRACE_MS), { kind: "Listen", ms: MAX_WAIT_MS })
  })

  it("never waits past the end of the watch", () => {
    assert.deepStrictEqual(waitAfter(initialState(0), "events", MAX_WATCH_MS - 5000), { kind: "Listen", ms: 5000 })
    assert.deepStrictEqual(waitAfter(initialState(0), "polling", MAX_WATCH_MS - 5000), { kind: "Sleep", ms: 5000 })
  })
})
