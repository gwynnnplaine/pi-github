/** gh commands run through bash that change GitHub, held to the writes setting like github_write. */
import * as Effect from "effect/Effect"
import type { Asker } from "./approval.ts"
import { ghWrite } from "./guard.ts"
import type { WritesMode } from "./mode.ts"

/** Why `command` must not run, or `undefined` to let it run. */
export const guardBash = Effect.fn("github.guard_bash")(function*(command: string, mode: WritesMode, asker: Asker) {
  const write = ghWrite(command)
  if (write === undefined || mode === "allow") return undefined
  if (mode === "off") return `${write} changes GitHub, and pi-github.writes is "off": this session only reads GitHub. Nothing was run. If the user wants the change, they can make it themselves.`
  if (!asker.hasUI) return `${write} changes GitHub, and pi-github.writes is "confirm", but this session has no UI to ask the user in. Nothing was run.`
  const isAllowed = yield* Effect.promise((signal) => asker.ui.confirm("Allow a gh command that changes GitHub?", command, { signal }))
  return isAllowed ? undefined : `The user declined ${write}. Nothing was run. Ask them what to change before trying again.`
})
