/**
 * Test seams for both tools: GitHub as a table of routes, git as a fixed
 * branch and origin. Every action test runs through `runRead`/`runWrite`, so
 * it exercises the same dispatch the tools use.
 */
import { assert } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import type { Reply } from "../src/actions/action.ts"
import { ACTIONS } from "../src/actions/registry.ts"
import { DownloadFailed, Downloads } from "../src/github/download.ts"
import { Gh, GhFailed } from "../src/github/gh.ts"
import { Reads } from "../src/github/reads.ts"
import { Git, NoBranch, Repos } from "../src/github/repo.ts"
import type { GithubParams, WriteParams } from "../src/spec.ts"
import type { StartResult, Watches as WatchesService } from "../src/watch/watches.ts"
import { Watches } from "../src/watch/watches.ts"
import { Approval, Declined } from "../src/writes/approval.ts"
import { WRITES } from "../src/writes/registry.ts"

export const REPO = { owner: "o", name: "r" }
export const BASE = "/repos/o/r"

/** A route that answers from the gh args: GraphQL routes by its query text, a write by the fields sent. */
export class Dynamic {
  constructor(readonly answer: (args: ReadonlyArray<string>) => unknown) {}
}

/**
 * Keys: a REST path for a GET (`/repos/o/r/pulls/2`, query string kept
 * except `per_page=100`), `"<METHOD> <path>"` for a write, or `"graphql"`.
 * Values are JSON, a `Dynamic`, or a `GhFailed` to fail with. A missing key answers like GitHub's 404.
 */
export type Routes = Readonly<Record<string, unknown>>

/** One gh call as the fake saw it. */
export interface GhCall {
  readonly operation: string
  readonly args: ReadonlyArray<string>
  readonly effect: "read" | "write"
}

const routeOf = (args: ReadonlyArray<string>): string => {
  if (args[1] === "graphql") return "graphql"
  const method = args[1] === "-X" ? args[2] : undefined
  const path = (method === undefined ? args.at(-1) : args[3]) ?? ""
  const bare = path.replace(/[?&]per_page=100$/, "")
  return method === undefined ? bare : `${method} ${bare}`
}

export const fakeGh = (routes: Routes, calls: Array<GhCall>) =>
  Gh.of({
    run: (operation, args, effect = "read") => {
      calls.push({ operation, args, effect })
      const route = routeOf(args)
      if (!(route in routes)) return Effect.fail(new GhFailed({ operation, code: 1, stderr: `gh: Not Found (HTTP 404) [${route}]`, isKilled: false, effect }))
      const answer = routes[route]
      const value = answer instanceof Dynamic ? answer.answer(args) : answer
      if (value instanceof GhFailed) return Effect.fail(value)
      return Effect.succeed(value === undefined ? "" : JSON.stringify(args.includes("--slurp") ? [value] : value))
    }
  })

/** The fields a write sent, as `gh api -f/-F name=value` pairs, in order. */
export const fieldsOf = (args: ReadonlyArray<string>): ReadonlyArray<readonly [string, string]> =>
  args.flatMap((arg, i) => {
    const flag = args[i - 1]
    if (flag !== "-f" && flag !== "-F") return []
    const at = arg.indexOf("=")
    return [[arg.slice(0, at), arg.slice(at + 1)] as const]
  })

export const fakeGit = (branch: string | undefined) =>
  Git.of({
    originUrl: () => Effect.succeed("https://github.com/o/r.git"),
    currentBranch: (cwd) => (branch === undefined ? Effect.fail(new NoBranch({ cwd, reason: "HEAD is detached" })) : Effect.succeed(branch))
  })

const noDownloads = Downloads.of({
  fetch: (url) => Effect.fail(new DownloadFailed({ url, reason: "offline" })),
  save: () => Effect.void,
  token: Effect.succeed(undefined)
})

/** Watches that start nothing: each start is pushed to `started` and answered with `answer`. */
export const fakeWatches = (started: Array<unknown> = [], answer: StartResult = { kind: "Started", waker: "untried" }): WatchesService["Service"] =>
  Watches.of({ start: (target) => Effect.sync(() => (started.push(target), answer)), resume: () => Effect.succeed(0) })

export interface World {
  readonly routes: Routes
  readonly calls?: Array<GhCall>
  /** The checked-out branch; `undefined` is a detached HEAD. Default `feature`. */
  readonly branch?: string | undefined
  /** Default: `fakeWatches()`. */
  readonly watches?: WatchesService["Service"]
  /** Default: every write allowed. */
  readonly approval?: Approval["Service"]
}

const layerOf = (world: World) => {
  const gh = Layer.succeed(Gh, fakeGh(world.routes, world.calls ?? []))
  const git = Layer.succeed(Git, fakeGit("branch" in world ? world.branch : "feature"))
  return Layer.mergeAll(
    Reads.layer.pipe(Layer.provideMerge(gh)),
    Repos.layer.pipe(Layer.provideMerge(git)),
    Layer.succeed(Downloads, noDownloads),
    Layer.succeed(Watches, world.watches ?? fakeWatches())
  )
}

export const runRead = (params: GithubParams, world: World) =>
  ACTIONS[params.action]({ action: params.action, params, repo: REPO, cwd: "/work" }).pipe(Effect.provide(layerOf(world)))

export const runWrite = (params: WriteParams, world: World) =>
  WRITES[params.action]({ action: params.action, params, repo: REPO, cwd: "/work" }).pipe(
    Effect.provideService(Approval, world.approval ?? Approval.allow),
    Effect.provide(layerOf(world))
  )

/**
 * Runs a write whose approval records each preview it is asked with and
 * declines: what it asked, how it ended, and the gh writes it sent.
 */
export const askedBy = (params: WriteParams, routes: Routes) =>
  Effect.gen(function*() {
    const asked: Array<string> = []
    const calls: Array<GhCall> = []
    const approval = Approval.of({ ask: (action, preview) => (asked.push(preview), Effect.fail(new Declined({ action, reason: "declined by the test." }))) })
    const exit = yield* Effect.exit(runWrite(params, { routes, calls, approval }))
    return { asked, exit, writes: calls.filter((call) => call.effect === "write") }
  })

export const textOf = (reply: Reply): string => reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")

/** The typed failure of an exit; fails the test on success or a defect. */
export const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.isTrue(Exit.isFailure(exit))
  if (Exit.isSuccess(exit)) throw new Error("expected a failure")
  const found = exit.cause.reasons.find(Cause.isFailReason)
  if (found === undefined) throw new Error(`expected a typed failure: ${Cause.pretty(exit.cause)}`)
  return found.error
}
