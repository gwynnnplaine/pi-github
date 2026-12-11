/** The user's say on a write before it runs, per the `writes` setting (./mode.ts). */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { AnyActionName } from "../spec.ts"
import { decide, type WritesMode } from "./mode.ts"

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

/** The part of Pi's context approval asks through. */
export interface Asker {
  readonly hasUI: boolean
  readonly ui: Pick<ExtensionContext["ui"], "confirm">
}

/** The user's answer to a yes/no dialog; dismissing it is a no. */
export const askUser = (ui: Asker["ui"], title: string, message: string): Effect.Effect<boolean> =>
  Effect.promise((signal) => ui.confirm(title, message, { signal }))

export class Approval extends Context.Service<Approval, {
  /** Succeeds when the write may run; `preview` says what it will do. */
  readonly ask: (action: AnyActionName, preview: string) => Effect.Effect<void, Declined>
}>()("github/Approval") {
  static readonly allow = Approval.of({ ask: () => Effect.void })

  static readonly refuse = (reason: string) => Approval.of({ ask: (action) => Effect.fail(new Declined({ action, reason })) })

  static readonly confirm = (ui: Asker["ui"]) =>
    Approval.of({
      ask: (action, preview) =>
        askUser(ui, `Allow github_write ${action}?`, preview).pipe(
          Effect.flatMap((isAllowed) => (isAllowed ? Effect.void : Effect.fail(new Declined({ action, reason: DECLINED_BY_USER }))))
        )
    })

  static readonly forMode = (mode: WritesMode, asker: Asker): Approval["Service"] => {
    const decision = decide(mode, asker.hasUI)
    if (decision === "Allow") return Approval.allow
    if (decision === "Ask") return Approval.confirm(asker.ui)
    return Approval.refuse(decision.reason)
  }
}
