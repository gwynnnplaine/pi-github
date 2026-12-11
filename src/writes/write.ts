/**
 * The contract each folder under src/writes implements: an action that also
 * says what it will change. The preview goes to Approval before any request,
 * so a new write cannot skip it.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { type Action, type ActionError, type Call, InvalidRequest, type Reply, type Services } from "../actions/action.ts"
import { slug } from "../github/repo.ts"
import type { WriteParams } from "../spec.ts"
import { Approval, type Declined } from "./approval.ts"

export interface Write<R> extends Action<R, WriteParams> {
  /** What the write will change and the text it will send, from the request alone. */
  readonly preview: (request: R, call: Call<WriteParams>) => string
}

export type RunnableWrite = (call: Call<WriteParams>) => Effect.Effect<Reply, ActionError | Declined, Services | Approval>

export const defineWrite = <R>(write: Write<R>): RunnableWrite => (call) =>
  Result.match(write.parse(call.params), {
    onFailure: (reason) => Effect.fail(new InvalidRequest({ action: call.action, reason })),
    onSuccess: (request) =>
      Approval.pipe(
        Effect.flatMap((approval) => approval.ask(call.action, write.preview(request, call))),
        Effect.flatMap(() => write.run(request, call))
      )
  })

/** `o/r#12`, or the PR a PR action falls back to without an id. */
export const pullTarget = (call: Call<WriteParams>, id: number | undefined): string =>
  id === undefined ? `the current branch's open PR in ${slug(call.repo)}` : `${slug(call.repo)}#${id}`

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
