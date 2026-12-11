/** The user's say on a write before it runs, per the `writes` setting (./mode.ts). */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import type { AnyActionName } from "../spec.ts"
import type { WritesMode } from "./mode.ts"

/** A write that did not run because the user, or the setting, did not allow it. */
export class Declined extends Data.TaggedError("Declined")<{
  readonly action: AnyActionName
  readonly reason: string
}> {
  override get message() {
    return `github_write ${this.action}: ${this.reason} Nothing was changed.`
  }
}

export const DECLINED_BY_USER = "the user declined it. Ask them what to change before trying again."
export const NO_UI = "pi-github.writes is \"confirm\", and this session has no UI to ask the user in."
export const WRITES_OFF = "pi-github.writes is \"off\": this session only reads GitHub."

/** The part of Pi's context approval asks through. */
export interface Asker {
  readonly hasUI: boolean
  readonly ui: Pick<ExtensionContext["ui"], "confirm">
}

export class Approval extends Context.Service<Approval, {
  /** Succeeds when the write may run; `preview` says what it will do. */
  readonly ask: (action: AnyActionName, preview: string) => Effect.Effect<void, Declined>
}>()("github/Approval") {
  static readonly allow = Approval.of({ ask: () => Effect.void })

  static readonly refuse = (reason: string) => Approval.of({ ask: (action) => Effect.fail(new Declined({ action, reason })) })

  /** Asks the user in a dialog; a dismissed dialog declines. */
  static readonly confirm = (ui: Asker["ui"]) =>
    Approval.of({
      ask: (action, preview) =>
        Effect.promise((signal) => ui.confirm(`Allow github_write ${action}?`, preview, { signal })).pipe(
          Effect.flatMap((isAllowed) => (isAllowed ? Effect.void : Effect.fail(new Declined({ action, reason: DECLINED_BY_USER }))))
        )
    })

  static readonly forMode = (mode: WritesMode, ctx: Asker): Approval["Service"] => {
    switch (mode) {
      case "allow":
        return Approval.allow
      case "confirm":
        return ctx.hasUI ? Approval.confirm(ctx.ui) : Approval.refuse(NO_UI)
      case "off":
        return Approval.refuse(WRITES_OFF)
      default:
        return absurd(mode)
    }
  }
}
