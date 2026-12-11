/** gh commands run through bash that change GitHub, held to the writes setting like github_write. */
import * as Effect from "effect/Effect"
import { type Asker, askUser } from "./approval.ts"
import { ghWrite } from "./guard.ts"
import { decide, type WritesMode } from "./mode.ts"

/** Why `command` must not run, or `undefined` to let it run. */
export const guardBash = Effect.fn("github.guard_bash")(function*(command: string, mode: WritesMode, asker: Asker) {
  const write = ghWrite(command)
  if (write === undefined) return undefined
  const decision = decide(mode, asker.hasUI)
  if (decision === "Allow") return undefined
  if (decision !== "Ask") return `${write} changes GitHub: ${decision.reason} Nothing was run.`
  const isAllowed = yield* askUser(asker.ui, "Allow a gh command that changes GitHub?", command)
  return isAllowed ? undefined : `The user declined ${write}. Nothing was run. Ask them what to change before trying again.`
})
