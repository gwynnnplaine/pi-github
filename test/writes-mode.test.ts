import { assert, describe, it } from "@effect/vitest"
import { modeOf, readMode, type WritesMode } from "../src/writes/mode.ts"

describe("readMode", () => {
  it.each<[unknown, WritesMode]>([
    [{}, "allow"],
    [{ "pi-github": {} }, "allow"],
    [{ "pi-github": { writes: "allow" } }, "allow"],
    [{ "pi-github": { writes: "confirm" } }, "confirm"],
    [{ "pi-github": { writes: "off" } }, "off"]
  ])("reads %j as %s", (settings, mode) => {
    assert.deepStrictEqual(readMode(settings), { mode, problem: undefined })
  })

  it.each([
    [{ "pi-github": { writes: "ask" } }, "pi-github.writes is \"ask\", not \"allow\", \"confirm\" or \"off\"; every GitHub write asks first until it is fixed."],
    [{ "pi-github": { writes: false } }, "pi-github.writes is false, not \"allow\", \"confirm\" or \"off\"; every GitHub write asks first until it is fixed."],
    [{ "pi-github": "confirm" }, "pi-github is \"confirm\", not \"allow\", \"confirm\" or \"off\"; every GitHub write asks first until it is fixed."]
  ])("confirms on %j", (settings, problem) => {
    assert.deepStrictEqual(readMode(settings), { mode: "confirm", problem })
  })
})

describe("modeOf", () => {
  it("reads the settings once per extension instance", () => {
    let reads = 0
    const pi = { getSettings: () => (reads += 1, { "pi-github": { writes: "off" } }) }
    assert.strictEqual(modeOf(pi).mode, "off")
    assert.strictEqual(modeOf(pi).mode, "off")
    assert.strictEqual(reads, 1)
  })
})
