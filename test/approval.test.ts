import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { InvalidRequest } from "../src/actions/action.ts"
import { Approval, type Asker, DECLINED_BY_USER, Declined } from "../src/writes/approval.ts"
import { decide, type Decision, NO_UI, WRITES_OFF, type WritesMode } from "../src/writes/mode.ts"
import { askedBy, failureOf } from "./harness.ts"

describe("decide", () => {
  it.each<[WritesMode, boolean, Decision]>([
    ["allow", true, "Allow"],
    ["allow", false, "Allow"],
    ["confirm", true, "Ask"],
    ["confirm", false, { kind: "Refuse", reason: NO_UI }],
    ["off", true, { kind: "Refuse", reason: WRITES_OFF }],
    ["off", false, { kind: "Refuse", reason: WRITES_OFF }]
  ])("%s with a UI %s: %j", (mode, hasUI, decision) => {
    assert.deepStrictEqual(decide(mode, hasUI), decision)
  })
})

interface Dialog {
  readonly title: string
  readonly message: string
}

/** A UI whose confirm records each dialog and answers `answer`. */
const withUI = (answer: boolean, dialogs: Array<Dialog>): Asker => ({
  hasUI: true,
  ui: { confirm: async (title, message) => (dialogs.push({ title, message }), answer) }
})

/** The reason the approval declined with, or `undefined` when it let the write run. */
const reasonOf = async (approval: Approval["Service"]): Promise<string | undefined> => {
  const exit = await Effect.runPromiseExit(approval.ask("comment", "Comment on issue o/r#12"))
  if (Exit.isSuccess(exit)) return undefined
  const error = failureOf(exit)
  return error instanceof Declined ? error.reason : String(error)
}

describe("Approval", () => {
  it("asks with the action and its preview, and lets the write run on yes", async () => {
    const dialogs: Array<Dialog> = []
    assert.isUndefined(await reasonOf(Approval.forMode("confirm", withUI(true, dialogs))))
    assert.deepStrictEqual(dialogs, [{ title: "Allow github_write comment?", message: "Comment on issue o/r#12" }])
  })

  it("declines on no", async () => {
    assert.strictEqual(await reasonOf(Approval.forMode("confirm", withUI(false, []))), DECLINED_BY_USER)
  })

  it("refuses with the reason decide gives, without a dialog", async () => {
    const dialogs: Array<Dialog> = []
    assert.strictEqual(await reasonOf(Approval.forMode("off", withUI(true, dialogs))), WRITES_OFF)
    assert.deepStrictEqual(dialogs, [])
  })

  it.effect("asks nothing for a request that does not parse", () =>
    Effect.gen(function*() {
      const { asked, exit } = yield* askedBy({ action: "comment", id: 12 }, {})
      assert.instanceOf(failureOf(exit), InvalidRequest)
      assert.deepStrictEqual(asked, [])
    }))
})
