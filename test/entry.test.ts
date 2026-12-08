import { assert, describe, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { SessionStartEvent, ToolCallEvent } from "@earendil-works/pi-coding-agent"
import { type EventHandler, type EventName, type Host, register } from "../src/effect/manifest.ts"
import { ENTRY } from "../src/watch/names.ts"
import { gates } from "../src/gates.ts"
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

type Handlers = { -readonly [K in EventName]?: EventHandler<K, Ctx> }

const ctxOf = (branch: ReadonlyArray<unknown>): Ctx => ({ ui: { notify: () => undefined }, sessionManager: { getBranch: () => branch } })

const START: SessionStartEvent = { type: "session_start", reason: "startup" }

const bash = (command: string): ToolCallEvent => ({ type: "tool_call", toolCallId: "t1", toolName: "bash", input: { command } })

const setup = () => {
  const handlers: Handlers = {}
  const host: Host<Ctx> = {
    on: (name, handler) => void Object.assign(handlers, { [name]: handler }),
    registerCommand: () => undefined,
    registerTool: () => undefined
  }
  let loads = 0
  const events: Array<string> = []
  register(spec, host, async () => {
    loads += 1
    return { event: async (name) => void events.push(name), command: async () => undefined, tool: async () => ({ content: [], details: {} }), dispose: async () => undefined }
  }, gates)
  return { handlers, loads: () => loads, events }
}

const settle = () => new Promise((done) => setTimeout(done, 5))

describe("gates", () => {
  it("loads nothing for a session without watches or a bash command that does not wait on CI", async () => {
    const { handlers, loads } = setup()
    await handlers.session_start?.(START, ctxOf([{ type: "custom", customType: "other", data: {} }]))
    assert.isUndefined(await handlers.tool_call?.(bash("gh pr checks 2"), ctxOf([])))
    await handlers.tool_call?.({ type: "tool_call", toolCallId: "t2", toolName: "read", input: { path: "x" } }, ctxOf([]))
    await settle()
    assert.strictEqual(loads(), 0)
  })

  it("loads the program to resume watches and to block a foreground CI wait", async () => {
    const { handlers, loads, events } = setup()
    await handlers.session_start?.(START, ctxOf([{ type: "custom", customType: ENTRY, data: {} }]))
    await handlers.tool_call?.(bash("gh pr checks 2 --watch"), ctxOf([]))
    await settle()
    assert.strictEqual(loads(), 1)
    assert.deepStrictEqual(events.toSorted(), ["session_start", "tool_call"])
  })
})
