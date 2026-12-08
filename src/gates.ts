/**
 * The events the program acts on only now and then: a session with CI
 * watches to resume, and a bash command that waits on CI in the foreground.
 * Everything else is answered here, without loading the program.
 */
import type { Gates } from "./effect/manifest.ts"
import type { spec } from "./spec.ts"
import { blockedWait } from "./watch/guard.ts"
import { ENTRY } from "./watch/names.ts"

interface Ctx {
  readonly sessionManager: { readonly getBranch: () => ReadonlyArray<unknown> }
}

const isWatchEntry = (entry: unknown): boolean =>
  typeof entry === "object" && entry !== null && "type" in entry && entry.type === "custom" && "customType" in entry && entry.customType === ENTRY

export const gates = {
  session_start: (_event, ctx) => ctx.sessionManager.getBranch().some(isWatchEntry),
  tool_call: (event) => event.toolName === "bash" && typeof event.input["command"] === "string" && blockedWait(event.input["command"]) !== undefined
} satisfies Gates<typeof spec, Ctx>
