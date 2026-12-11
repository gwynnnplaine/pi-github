/**
 * The contract each folder under src/writes implements. `plan` reads GitHub,
 * decides and refuses; `preview` says what `apply` will change, from the
 * plan alone; `apply` only writes. Approval sits between plan and apply, so
 * a new write cannot skip it, and a write with nothing to do asks nothing.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { type ActionError, type Call, InvalidRequest, type Reply, type Services } from "../actions/action.ts"
import type { WriteParams } from "../spec.ts"
import { Approval, type Declined } from "./approval.ts"

/** What `plan` found: nothing to do, answered with `reply`, or the exact change to confirm and apply. */
export type Planned<P> =
  | { readonly kind: "Done"; readonly reply: Reply }
  | { readonly kind: "Confirm"; readonly plan: P }

export const done = (reply: Reply): Planned<never> => ({ kind: "Done", reply })

export const toConfirm = <P>(plan: P): Planned<P> => ({ kind: "Confirm", plan })

export interface Write<R, P> {
  /** The write's own request from the flat params; the message says what to fix. */
  readonly parse: (params: WriteParams) => Result.Result<R, string>
  readonly plan: (request: R, call: Call<WriteParams>) => Effect.Effect<Planned<P>, ActionError, Services>
  readonly preview: (plan: P) => string
  readonly apply: (plan: P, call: Call<WriteParams>) => Effect.Effect<Reply, ActionError, Services>
}

export type RunnableWrite = (call: Call<WriteParams>) => Effect.Effect<Reply, ActionError | Declined, Services | Approval>

const runPlanned = <R, P>(write: Write<R, P>, request: R, call: Call<WriteParams>) =>
  Effect.gen(function*() {
    const planned = yield* write.plan(request, call)
    if (planned.kind === "Done") return planned.reply
    const approval = yield* Approval
    yield* approval.ask(call.action, write.preview(planned.plan))
    return yield* write.apply(planned.plan, call)
  })

export const defineWrite = <R, P>(write: Write<R, P>): RunnableWrite => (call) =>
  Result.match(write.parse(call.params), {
    onFailure: (reason) => Effect.fail(new InvalidRequest({ action: call.action, reason })),
    onSuccess: (request) => runPlanned(write, request, call)
  })

/** `label: a, b`, or nothing for an empty list. */
export const listFact = (label: string, names: ReadonlyArray<string>): string | undefined =>
  names.length === 0 ? undefined : `${label}: ${names.join(", ")}`

/** A text the write sends, under its label; nothing when it sends none. */
export type Text = readonly [label: string, text: string | undefined]

/** The facts one per line, then each text the write sends as its own block. */
export const previewOf = (facts: ReadonlyArray<string | undefined>, texts: ReadonlyArray<Text>): string =>
  [
    facts.filter((fact) => fact !== undefined).join("\n"),
    ...texts.flatMap(([label, text]) => (text === undefined ? [] : [`${label}:\n${text}`]))
  ].join("\n\n")
