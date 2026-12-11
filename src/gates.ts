/**
 * What the entry decides without loading the program: which events it acts
 * on (a session with CI watches to resume or a setting to warn about, a bash
 * command that waits on CI or changes GitHub while writes are guarded), and
 * whether github_write is registered at all.
 */
import type { Entry } from "./effect/manifest.ts"
import type { spec } from "./spec.ts"
import { blockedWait } from "./watch/guard.ts"
import { ENTRY } from "./watch/names.ts"
import { ghWrite } from "./writes/guard.ts"
import { modeOf, type SettingsSource } from "./writes/mode.ts"

interface Ctx {
  readonly sessionManager: { readonly getBranch: () => ReadonlyArray<unknown> }
}

const isWatchEntry = (entry: unknown): boolean =>
  typeof entry === "object" && entry !== null && "type" in entry && entry.type === "custom" && "customType" in entry && entry.customType === ENTRY

const isGuarded = (pi: SettingsSource, command: string): boolean =>
  blockedWait(command) !== undefined || (modeOf(pi).mode !== "allow" && ghWrite(command) !== undefined)

export const entryOf = (pi: SettingsSource) => ({
  gates: {
    session_start: (_event, ctx) => ctx.sessionManager.getBranch().some(isWatchEntry) || modeOf(pi).problem !== undefined,
    tool_call: (event) => event.toolName === "bash" && typeof event.input["command"] === "string" && isGuarded(pi, event.input["command"])
  },
  lateTools: { github_write: () => modeOf(pi).mode !== "off" }
}) satisfies Entry<typeof spec, Ctx>
