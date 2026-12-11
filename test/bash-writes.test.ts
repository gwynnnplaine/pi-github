import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import type { Asker } from "../src/writes/approval.ts"
import { guardBash } from "../src/writes/bash.ts"
import type { WritesMode } from "../src/writes/mode.ts"

interface Dialog {
  readonly title: string
  readonly message: string
}

/** A UI whose confirm records each dialog and answers `answer`. */
const withUI = (answer: boolean, dialogs: Array<Dialog>): Asker => ({
  hasUI: true,
  ui: { confirm: async (title, message) => (dialogs.push({ title, message }), answer) }
})

const noUI: Asker = { hasUI: false, ui: withUI(true, []).ui }

const COMMENT = "gh pr comment 12 --body hi"

const guard = (command: string, mode: WritesMode, asker: Asker) => Effect.runPromise(guardBash(command, mode, asker))

describe("guardBash", () => {
  it("allow runs gh writes without asking", async () => {
    const dialogs: Array<Dialog> = []
    assert.isUndefined(await guard(COMMENT, "allow", withUI(false, dialogs)))
    assert.deepStrictEqual(dialogs, [])
  })

  it("off blocks them", async () => {
    assert.strictEqual(
      await guard(COMMENT, "off", withUI(true, [])),
      "gh pr comment changes GitHub, and pi-github.writes is \"off\": this session only reads GitHub. Nothing was run. If the user wants the change, they can make it themselves."
    )
  })

  it("confirm asks with the command and runs it on yes", async () => {
    const dialogs: Array<Dialog> = []
    assert.isUndefined(await guard(COMMENT, "confirm", withUI(true, dialogs)))
    assert.deepStrictEqual(dialogs, [{ title: "Allow a gh command that changes GitHub?", message: COMMENT }])
  })

  it("confirm blocks on no", async () => {
    assert.strictEqual(
      await guard(COMMENT, "confirm", withUI(false, [])),
      "The user declined gh pr comment. Nothing was run. Ask them what to change before trying again."
    )
  })

  it("confirm blocks without a UI to ask in", async () => {
    assert.strictEqual(
      await guard(COMMENT, "confirm", noUI),
      "gh pr comment changes GitHub, and pi-github.writes is \"confirm\", but this session has no UI to ask the user in. Nothing was run."
    )
  })

  it.each<WritesMode>(["confirm", "off"])("%s lets gh reads run without asking", async (mode) => {
    const dialogs: Array<Dialog> = []
    assert.isUndefined(await guard("gh pr view 12", mode, withUI(false, dialogs)))
    assert.deepStrictEqual(dialogs, [])
  })
})
