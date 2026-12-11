/**
 * The startup half of an extension: what it subscribes to and registers, with
 * no Effect import. Pi loads every extension entry before its first paint, and
 * a static `effect` import there costs ~110 ms of startup; this module keeps it
 * at ~0. The Effect program (./program.ts) is loaded with `import()` on its
 * first callback, never before.
 *
 * Pi awaits each event handler in turn, `session_start` included, before it
 * finishes starting. An event dispatched `"detached"` resolves at once and runs
 * on a later macrotask, so loading its program never holds Pi's startup chain.
 *
 * `test/startup.test.ts` fails if an extension entry imports anything heavy.
 */
import type {
  AfterProviderResponseEvent,
  AgentEndEvent,
  AgentSettledEvent,
  AgentStartEvent,
  AgentToolResult,
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  ContextEvent,
  ContextEventResult,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionToolContext,
  InputEvent,
  InputEventResult,
  MessageEndEvent,
  MessageEndEventResult,
  ModelSelectEvent,
  SessionCompactEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  SessionTreeEvent,
  ToolAnnotations,
  ToolCallEvent,
  ToolCallEventResult,
  ToolResultEvent,
  ToolResultEventResult,
  TurnEndEvent,
  TurnEndEventResult,
  TurnStartEvent
} from "@earendil-works/pi-coding-agent"
import type { Schema } from "@earendil-works/pi-schema"

/** Pi events an extension can subscribe to: the event payload and what a handler may return. */
export interface EventMap {
  readonly session_start: { readonly event: SessionStartEvent; readonly result: undefined }
  readonly session_shutdown: { readonly event: SessionShutdownEvent; readonly result: undefined }
  readonly session_tree: { readonly event: SessionTreeEvent; readonly result: undefined }
  readonly session_compact: { readonly event: SessionCompactEvent; readonly result: undefined }
  readonly context: { readonly event: ContextEvent; readonly result: ContextEventResult }
  readonly before_agent_start: { readonly event: BeforeAgentStartEvent; readonly result: BeforeAgentStartEventResult }
  readonly agent_start: { readonly event: AgentStartEvent; readonly result: undefined }
  readonly agent_end: { readonly event: AgentEndEvent; readonly result: undefined }
  readonly agent_settled: { readonly event: AgentSettledEvent; readonly result: undefined }
  readonly after_provider_response: { readonly event: AfterProviderResponseEvent; readonly result: undefined }
  readonly turn_start: { readonly event: TurnStartEvent; readonly result: undefined }
  readonly turn_end: { readonly event: TurnEndEvent; readonly result: TurnEndEventResult }
  readonly message_end: { readonly event: MessageEndEvent; readonly result: MessageEndEventResult }
  readonly model_select: { readonly event: ModelSelectEvent; readonly result: undefined }
  readonly tool_call: { readonly event: ToolCallEvent; readonly result: ToolCallEventResult }
  readonly tool_result: { readonly event: ToolResultEvent; readonly result: ToolResultEventResult }
  readonly input: { readonly event: InputEvent; readonly result: InputEventResult }
}

export type EventName = keyof EventMap

/**
 * How Pi waits on a handler. `"awaited"`: Pi waits for it and uses its result.
 * `"detached"`: Pi gets `undefined` at once; the handler runs after Pi's emit chain
 * returns. Only events whose result is `undefined` may be detached.
 */
export type Dispatch = "awaited" | "detached"

export type DispatchOf<K extends EventName> = undefined extends EventMap[K]["result"]
  ? [EventMap[K]["result"]] extends [undefined] ? Dispatch : "awaited"
  : "awaited"

export type EventsSpec = { readonly [K in EventName]?: DispatchOf<K> }

export interface CommandSpec {
  readonly description: string
  /** Fixed argument values offered by tab completion. */
  readonly completions: ReadonlyArray<string>
}

export interface ToolSpec<P extends Schema = Schema> {
  readonly label: string
  readonly description: string
  readonly promptSnippet: string
  /** Rules Pi adds to the system prompt while the tool is active; each names the tool, since Pi lists them flat. */
  readonly promptGuidelines?: ReadonlyArray<string>
  /** "sequential" keeps a call from running beside the other calls of the same message. */
  readonly executionMode?: "sequential" | "parallel"
  /** Hints permission extensions read, such as whether the tool only reads. */
  readonly annotations?: ToolAnnotations
  readonly parameters: P
}

/** Everything Pi must know at load time. Handlers live in the program, keyed by these names. */
export interface Spec {
  readonly name: string
  readonly events: EventsSpec
  readonly commands: Readonly<Record<string, CommandSpec>>
  readonly tools: Readonly<Record<string, ToolSpec>>
}

export const defineSpec = <const S extends Spec>(spec: S): S => spec

/** The event names `S` subscribes to. */
export type SpecEvent<S extends Spec> = keyof S["events"] & EventName

/** A handler for event `K` as Pi calls it, given context `C`. */
export type EventHandler<K extends EventName, C = ExtensionContext> = (
  event: EventMap[K]["event"],
  ctx: C
) => Promise<EventMap[K]["result"] | void>

/**
 * A started program: one dispatcher per callback kind over one Effect runtime.
 * Each takes the spec name it was registered under; the program owns the typed handlers.
 * Tool params arrive undecoded: the program decodes them with the tool's schema.
 */
export interface Started<S extends Spec, C = ExtensionContext> {
  readonly event: <K extends SpecEvent<S>>(
    name: K,
    payload: EventMap[K]["event"],
    ctx: C
  ) => Promise<EventMap[K]["result"] | void>
  readonly command: (name: keyof S["commands"] & string, args: string, ctx: ExtensionCommandContext) => Promise<void>
  readonly tool: (
    name: keyof S["tools"] & string,
    params: unknown,
    signal: AbortSignal | undefined,
    ctx: ExtensionToolContext
  ) => Promise<AgentToolResult<unknown>>
  readonly dispose: () => Promise<void>
}

/**
 * Per event, a cheap check that runs in the entry, before the program loads:
 * when it answers false the event is ignored and nothing loads. It keeps an
 * event the program rarely acts on (every bash call, every session start) from
 * loading the program each time. A gate must not import anything heavy.
 */
export type Gates<S extends Spec, C = ExtensionContext> = {
  readonly [K in SpecEvent<S>]?: (event: EventMap[K]["event"], ctx: C) => boolean
}

/** What the entry adds to the spec at load: gates, and tools whose registration waits for Pi's settings. */
export interface Entry<S extends Spec, C = ExtensionContext> {
  readonly gates?: Gates<S, C>
  /**
   * Tools registered on session_start, and only if their check passes then:
   * Pi's settings cannot be read while an extension loads. Other tools register at load.
   */
  readonly lateTools?: { readonly [K in keyof S["tools"]]?: () => boolean }
}

export interface Program<S extends Spec> {
  readonly start: (pi: ExtensionAPI) => Started<S>
}

export type LoadProgram<S extends Spec> = () => Promise<{ readonly default: Program<S> }>

/**
 * What registration needs from Pi; tests pass a fake. `C` is the context
 * events carry: Pi's `ExtensionContext`, or a test's small stand-in.
 */
export interface Host<C> {
  readonly on: <K extends EventName>(name: K, handler: EventHandler<K, C>) => void
  readonly registerCommand: ExtensionAPI["registerCommand"]
  readonly registerTool: ExtensionAPI["registerTool"]
}

/** The part of an event context a failed program load is reported through. */
export interface Notifies {
  readonly ui: { readonly notify: (message: string, type: "error") => void }
}

/**
 * One `pi.on` per event, each checked against Pi's overload for that name, so
 * a handler's payload and result types are Pi's own. A key added to EventMap
 * is a compile error here until it has its line.
 */
const ON: { readonly [K in EventName]: (pi: ExtensionAPI, handler: EventHandler<K>) => void } = {
  session_start: (pi, handler) => { pi.on("session_start", handler) },
  session_shutdown: (pi, handler) => { pi.on("session_shutdown", handler) },
  session_tree: (pi, handler) => { pi.on("session_tree", handler) },
  session_compact: (pi, handler) => { pi.on("session_compact", handler) },
  context: (pi, handler) => { pi.on("context", handler) },
  before_agent_start: (pi, handler) => { pi.on("before_agent_start", handler) },
  agent_start: (pi, handler) => { pi.on("agent_start", handler) },
  agent_end: (pi, handler) => { pi.on("agent_end", handler) },
  agent_settled: (pi, handler) => { pi.on("agent_settled", handler) },
  after_provider_response: (pi, handler) => { pi.on("after_provider_response", handler) },
  turn_start: (pi, handler) => { pi.on("turn_start", handler) },
  turn_end: (pi, handler) => { pi.on("turn_end", handler) },
  message_end: (pi, handler) => { pi.on("message_end", handler) },
  model_select: (pi, handler) => { pi.on("model_select", handler) },
  tool_call: (pi, handler) => { pi.on("tool_call", handler) },
  tool_result: (pi, handler) => { pi.on("tool_result", handler) },
  input: (pi, handler) => { pi.on("input", handler) }
}

type RunTool = (name: string, params: unknown, signal: AbortSignal | undefined, ctx: ExtensionToolContext) => Promise<AgentToolResult<unknown>>

/** Registers each tool of `spec` now, or on session_start when `lateTools` has a check for it. */
const registerTools = <C>(
  spec: Spec,
  host: Host<C>,
  lateTools: { readonly [name: string]: (() => boolean) | undefined },
  run: RunTool
): void => {
  const registerTool = (name: string, tool: ToolSpec): void =>
    host.registerTool({
      name,
      label: tool.label,
      description: tool.description,
      promptSnippet: tool.promptSnippet,
      ...(tool.promptGuidelines === undefined ? {} : { promptGuidelines: [...tool.promptGuidelines] }),
      ...(tool.executionMode === undefined ? {} : { executionMode: tool.executionMode }),
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
      parameters: tool.parameters,
      execute: (_toolCallId, params, signal, _onUpdate, ctx) => run(name, params, signal, ctx)
    })
  const checkOf = (name: string): (() => boolean) | undefined => (Object.hasOwn(lateTools, name) ? lateTools[name] : undefined)
  const tools = Object.entries(spec.tools)
  for (const [name, tool] of tools) if (checkOf(name) === undefined) registerTool(name, tool)
  const late = tools.filter(([name]) => checkOf(name) !== undefined)
  if (late.length === 0) return
  host.on("session_start", async () => {
    for (const [name, tool] of late) if (checkOf(name)?.() === true) registerTool(name, tool)
  })
}

/**
 * Registers `spec` on `host`. `start` runs once, on the first callback, and
 * the program it returns is disposed on `session_shutdown`. Detached handlers
 * queued before shutdown are dropped.
 */
export const register = <S extends Spec, C extends Notifies>(
  spec: S,
  host: Host<C>,
  start: () => Promise<Started<S, C>>,
  entry: Entry<S, C> = {}
): void => {
  const gates: Gates<S, C> = entry.gates ?? {}
  let started: Promise<Started<S, C>> | undefined
  const program = (): Promise<Started<S, C>> => (started ??= start())

  let shutDown = false
  const detach = <K extends SpecEvent<S>>(name: K, event: EventMap[K]["event"], ctx: C): void => {
    setTimeout(() => {
      if (shutDown) return
      program().then(
        (running) => running.event(name, event, ctx),
        (error: unknown) => ctx.ui.notify(`${spec.name}: loading failed:\n${String(error)}`, "error")
      )
    }, 0)
  }

  const gateOf = <K extends SpecEvent<S>>(name: K): ((event: EventMap[K]["event"], ctx: C) => boolean) => gates[name] ?? (() => true)

  const subscribe = (name: SpecEvent<S>, dispatch: Dispatch): void => {
    const isOpen = gateOf(name)
    switch (dispatch) {
      case "awaited":
        host.on(name, async (event, ctx) => {
          if (isOpen(event, ctx)) return (await program()).event(name, event, ctx)
        })
        break
      case "detached":
        host.on(name, async (event, ctx) => {
          if (isOpen(event, ctx)) detach(name, event, ctx)
        })
        break
      default:
        return absurd(dispatch)
    }
  }

  /** Object.keys widens to string; this checks a key really is one of the spec's events. */
  const isSpecEvent = (name: string): name is SpecEvent<S> => Object.hasOwn(ON, name) && Object.hasOwn(spec.events, name)
  for (const name of Object.keys(spec.events)) {
    if (!isSpecEvent(name)) continue
    const dispatch = spec.events[name]
    if (dispatch !== undefined) subscribe(name, dispatch)
  }

  for (const [name, command] of Object.entries(spec.commands)) {
    host.registerCommand(name, {
      description: command.description,
      getArgumentCompletions: (prefix) =>
        command.completions.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
      handler: async (args, ctx) => (await program()).command(name, args, ctx)
    })
  }

  registerTools(spec, host, entry.lateTools ?? {}, async (name, params, signal, ctx) => (await program()).tool(name, params, signal, ctx))

  host.on("session_shutdown", async () => {
    shutDown = true
    if (started !== undefined) await (await started).dispose()
  })
}

/** A value of type `never`: a `switch` reached its `default` with every case handled. */
const absurd = (value: never): never => {
  throw new Error(`unreachable: ${String(value)}`)
}

/** The Pi extension factory: registers `spec` on Pi and loads the program with `import()` on its first callback. */
export const defineExtension = <S extends Spec>(spec: S, load: LoadProgram<S>, entryOf: (pi: ExtensionAPI) => Entry<S> = () => ({})) => (pi: ExtensionAPI): void =>
  register(
    spec,
    {
      on: (name, handler) => ON[name](pi, handler),
      registerCommand: pi.registerCommand.bind(pi),
      registerTool: pi.registerTool.bind(pi)
    },
    () => load().then((module) => module.default.start(pi)),
    entryOf(pi)
  )
