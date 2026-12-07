/**
 * The Effect half of an extension, loaded with `import()` by ./manifest.ts.
 * One `ManagedRuntime` per extension holds its layer; every Pi callback runs
 * as an Effect with the call's context provided as a service.
 *
 * Failure policy, per callback kind:
 * - events fail open: the cause is shown with `ui.notify` and the handler
 *   returns nothing, so a broken extension never blocks a tool call or a turn.
 * - commands report the same way; there is no caller to return to.
 * - tools reject with the pretty cause, which Pi turns into an error result,
 *   and on params their schema rejects (Pi checks them first, so this is a defect).
 * Interruption (Pi's abort signal, or shutdown) is silent.
 */
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionToolContext
} from "@earendil-works/pi-coding-agent"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as ManagedRuntime from "effect/ManagedRuntime"
import { compile, type Static } from "@earendil-works/pi-schema"
import type { EventMap, Program, Spec, SpecEvent, Started } from "./manifest.ts"

/** The extension's handle on Pi: register entries, send messages, read session state. */
export class PiApi extends Context.Service<PiApi, ExtensionAPI>()("pi-effect/PiApi") {}

/** The context of the event being handled. */
export class PiContext extends Context.Service<PiContext, ExtensionContext>()("pi-effect/PiContext") {}

/** The context of the command being run. */
export class PiCommandContext
  extends Context.Service<PiCommandContext, ExtensionCommandContext>()("pi-effect/PiCommandContext")
{}

/** The context of the tool call being executed. */
export class PiToolContext extends Context.Service<PiToolContext, ExtensionToolContext>()("pi-effect/PiToolContext") {}

/**
 * Handlers for every name in the spec; a missing or extra key is a type error.
 * `R` is what the extension's layer provides. Errors are `unknown` because this
 * is the boundary where every failure is reported (see the module comment).
 */
export interface Handlers<S extends Spec, R> {
  readonly events: {
    readonly [K in SpecEvent<S>]: (
      event: EventMap[K]["event"]
    ) => Effect.Effect<EventMap[K]["result"] | void, unknown, R | PiApi | PiContext>
  }
  readonly commands: {
    readonly [K in keyof S["commands"]]: (args: string) => Effect.Effect<void, unknown, R | PiApi | PiCommandContext>
  }
  readonly tools: {
    readonly [K in keyof S["tools"]]: (
      params: Static<S["tools"][K]["parameters"]>
    ) => Effect.Effect<AgentToolResult<unknown>, unknown, R | PiApi | PiToolContext>
  }
}

const report = (ctx: ExtensionContext, where: string, cause: Cause.Cause<unknown>): void => {
  if (Cause.hasInterruptsOnly(cause)) return
  ctx.ui.notify(`${where} failed:\n${Cause.pretty(cause)}`, "error")
}

/**
 * The program for `spec`. `layer` builds the extension's services once, on the
 * first callback, and is released on `session_shutdown`.
 */
export const defineProgram = <S extends Spec, R, E>(
  spec: S,
  layer: Layer.Layer<R, E, PiApi>,
  handlers: Handlers<S, R>
): Program<S> => ({
  start: (pi): Started<S> => {
    const runtime = ManagedRuntime.make(Layer.provideMerge(layer, Layer.succeed(PiApi, pi)))
    return {
      event: async (name, payload, ctx) => {
        const exit = await runtime.runPromiseExit(
          Effect.provideService(handlers.events[name](payload), PiContext, ctx),
          { signal: ctx.signal }
        )
        if (Exit.isSuccess(exit)) return exit.value
        report(ctx, `${spec.name}: ${name}`, exit.cause)
        return undefined
      },
      command: async (name, args, ctx) => {
        const exit = await runtime.runPromiseExit(
          Effect.provideService(handlers.commands[name](args), PiCommandContext, ctx),
          { signal: ctx.signal }
        )
        if (Exit.isFailure(exit)) report(ctx, `${spec.name}: /${name}`, exit.cause)
      },
      tool: async (name, params, signal, ctx) => {
        // Pi validated `params` against this schema already; decoding again
        // (one schema compile, well under 1 ms) gives the handler a typed value.
        const tool = spec.tools[name]
        if (tool === undefined) throw new Error(`${spec.name}: no tool ${name} in the spec`)
        const decoded = compile<S["tools"][typeof name]["parameters"]>(tool.parameters).validate(params)
        if (!decoded.ok) {
          throw new Error(`${spec.name}: ${name} got parameters its schema rejects: ${JSON.stringify(decoded.errors)}`)
        }
        const exit = await runtime.runPromiseExit(
          Effect.provideService(handlers.tools[name](decoded.value), PiToolContext, ctx),
          { signal }
        )
        if (Exit.isSuccess(exit)) return exit.value
        // Pi's abort: a plain result, since Pi already shows the turn as aborted.
        if (Cause.hasInterruptsOnly(exit.cause)) return { content: [{ type: "text", text: "Aborted." }], details: undefined }
        // An expected failure is a typed value whose message is written for the model: no stack.
        const expected = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
        if (expected instanceof Error) throw new Error(expected.message)
        throw new Error(`${spec.name}: ${name} failed:\n${Cause.pretty(exit.cause)}`)
      },
      dispose: () => runtime.dispose()
    }
  }
})
