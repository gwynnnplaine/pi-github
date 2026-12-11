import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { SessionStartEvent, ToolAnnotations, ToolCallEvent } from "@earendil-works/pi-coding-agent"
import { type EventHandler, type EventName, type Host, register } from "../src/effect/manifest.ts"
import { ENTRY } from "../src/watch/names.ts"
import { entryOf } from "../src/gates.ts"
import { spec } from "../src/spec.ts"

/** Every module `file` imports statically, transitively; `import()` is lazy and not followed. */
const staticImports = (file: string, seen = new Set<string>()): Set<string> => {
  if (seen.has(file)) return seen
  seen.add(file)
  const source = readFileSync(file, "utf8")
  for (const found of source.matchAll(/^import\s+(?!type\b)[^'"]*?from\s+["']([^"']+)["']/gm)) {
    const target = found[1] ?? ""
    if (target.startsWith(".")) staticImports(resolve(dirname(file), target), seen)
    else seen.add(target)
  }
  return seen
}

describe("entry", () => {
  it("imports no effect statically, so Pi starts without loading it", () => {
    const heavy = [...staticImports(resolve("src/index.ts"))].filter((m) => m === "effect" || m.startsWith("effect/"))
    assert.deepStrictEqual(heavy, [])
  })
})

interface Ctx {
  readonly ui: { readonly notify: (message: string, type: "error") => void }
  readonly sessionManager: { readonly getBranch: () => ReadonlyArray<unknown> }
}

type Handlers = { -readonly [K in EventName]?: Array<EventHandler<K, Ctx>> }

const ctxOf = (branch: ReadonlyArray<unknown>): Ctx => ({ ui: { notify: () => undefined }, sessionManager: { getBranch: () => branch } })

const START: SessionStartEvent = { type: "session_start", reason: "startup" }

const bash = (command: string): ToolCallEvent => ({ type: "tool_call", toolCallId: "t1", toolName: "bash", input: { command } })

/** Pi's merged settings with `"pi-github": { writes }`, or none. */
const settingsOf = (writes: unknown) => ({ getSettings: () => (writes === undefined ? {} : { "pi-github": { writes } }) })

interface Registered {
  readonly name: string
  readonly annotations: ToolAnnotations | undefined
}

const namesOf = (tools: ReadonlyArray<Registered>) => tools.map((tool) => tool.name)

const setup = (writes?: unknown) => {
  const handlers: Handlers = {}
  const tools: Array<Registered> = []
  const host: Host<Ctx> = {
    on: (name, handler) => void Object.assign(handlers, { [name]: [...(handlers[name] ?? []), handler] }),
    registerCommand: () => undefined,
    registerTool: (tool) => void tools.push({ name: tool.name, annotations: tool.annotations })
  }
  let loads = 0
  const events: Array<string> = []
  register(spec, host, async () => {
    loads += 1
    return { event: async (name) => void events.push(name), command: async () => undefined, tool: async () => ({ content: [], details: {} }), dispose: async () => undefined }
  }, entryOf(settingsOf(writes)))
  const start = async (branch: ReadonlyArray<unknown>) => {
    for (const handler of handlers.session_start ?? []) await handler(START, ctxOf(branch))
  }
  const toolCall = async (event: ToolCallEvent) => {
    const results = []
    for (const handler of handlers.tool_call ?? []) results.push(await handler(event, ctxOf([])))
    return results.find((result) => result !== undefined)
  }
  return { start, toolCall, tools, loads: () => loads, events }
}

const settle = () => new Promise((done) => setTimeout(done, 5))

describe("gates", () => {
  it("loads nothing for a session without watches, a bash command that does not wait on CI, or a gh write by default", async () => {
    const { start, toolCall, loads } = setup()
    await start([{ type: "custom", customType: "other", data: {} }])
    assert.isUndefined(await toolCall(bash("gh pr checks 2")))
    assert.isUndefined(await toolCall(bash("gh pr comment 2 --body hi")))
    await toolCall({ type: "tool_call", toolCallId: "t2", toolName: "read", input: { path: "x" } })
    await settle()
    assert.strictEqual(loads(), 0)
  })

  it("loads the program to resume watches and to block a foreground CI wait", async () => {
    const { start, toolCall, loads, events } = setup()
    await start([{ type: "custom", customType: ENTRY, data: {} }])
    await toolCall(bash("gh pr checks 2 --watch"))
    await settle()
    assert.strictEqual(loads(), 1)
    assert.deepStrictEqual(events.toSorted(), ["session_start", "tool_call"])
  })

  it.each(["confirm", "off"])("loads the program for a gh write, and not for a gh read, when writes is %s", async (writes) => {
    const { toolCall, loads, events } = setup(writes)
    await toolCall(bash("gh pr comment 2 --body hi"))
    await toolCall(bash("gh pr view 2"))
    assert.strictEqual(loads(), 1)
    assert.deepStrictEqual(events, ["tool_call"])
  })

  it("loads the program on session_start to warn about an invalid writes value", async () => {
    const { start, loads, events } = setup("ask")
    await start([])
    await settle()
    assert.strictEqual(loads(), 1)
    assert.deepStrictEqual(events, ["session_start"])
  })
})

describe("tools", () => {
  it.each([undefined, "allow", "confirm"])("registers github at load and github_write on session_start when writes is %s", async (writes) => {
    const { start, tools } = setup(writes)
    assert.deepStrictEqual(namesOf(tools), ["github"])
    await start([])
    assert.deepStrictEqual(namesOf(tools), ["github", "github_write"])
  })

  it("never registers github_write when writes is off", async () => {
    const { start, tools } = setup("off")
    await start([])
    assert.deepStrictEqual(namesOf(tools), ["github"])
  })

  it("marks github read-only and github_write destructive", async () => {
    const { start, tools } = setup()
    await start([])
    assert.deepStrictEqual(tools.map((tool) => [tool.name, tool.annotations]), [
      ["github", { readOnlyHint: true }],
      ["github_write", { destructiveHint: true }]
    ])
  })
})
