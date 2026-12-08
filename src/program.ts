/**
 * The interpreter: resolve the repository, look the action up in the
 * registry, run it with the services it needs. Loaded with `import()` on the
 * first call (see ./effect/manifest.ts).
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { isToolCallEventType } from "@earendil-works/pi-coding-agent"
import { InvalidRequest } from "./actions/action.ts"
import { ACTIONS } from "./actions/registry.ts"
import { WRITES } from "./writes/registry.ts"
import { defineProgram, PiApi, PiContext, PiToolContext } from "./effect/program.ts"
import { blockedWait } from "./watch/guard.ts"
import { ENTRY } from "./watch/names.ts"
import { Watches, WatchSink } from "./watch/watches.ts"
import { Downloads } from "./github/download.ts"
import { Gh } from "./github/gh.ts"
import { Reads } from "./github/reads.ts"
import { Git, Repos } from "./github/repo.ts"
import type { AnyActionName } from "./spec.ts"
import { spec } from "./spec.ts"

const GhLive = Layer.effect(Gh, Effect.map(PiApi, Gh.fromPi))

export const ServicesLive = Layer.mergeAll(
  Repos.layer.pipe(Layer.provideMerge(Git.layer)),
  Reads.layer,
  Watches.layer.pipe(Layer.provide(WatchSink.layer))
).pipe(
  Layer.provideMerge(GhLive),
  Layer.merge(Downloads.layer)
)

/** The repository a call names, else the working directory's; both tools share it. */
const repoOf = (action: AnyActionName, owner: string | undefined, repo: string | undefined, cwd: string) => {
  if ((owner === undefined) !== (repo === undefined)) {
    return Effect.fail(new InvalidRequest({ action, reason: "pass owner and repo together, or neither to use the working directory's repository." }))
  }
  const given = owner === undefined || repo === undefined ? undefined : { owner, name: repo }
  return Effect.flatMap(Repos, (repos) => repos.resolve(given, cwd))
}

export default defineProgram(spec, ServicesLive, {
  events: {
    session_start: () =>
      Effect.gen(function*() {
        const ctx = yield* PiContext
        const data = ctx.sessionManager.getBranch().flatMap((entry) => (entry.type === "custom" && entry.customType === ENTRY ? [entry.data] : []))
        if (data.length === 0) return
        const resumed = yield* Effect.flatMap(Watches, (watches) => watches.resume(data))
        if (resumed > 0) ctx.ui.notify(`github: resumed ${resumed} CI watch${resumed === 1 ? "" : "es"}.`, "info")
      }),
    tool_call: (event) => {
      if (!isToolCallEventType("bash", event)) return Effect.void
      const reason = blockedWait(event.input.command)
      return Effect.succeed(reason === undefined ? undefined : { block: true, reason })
    }
  },
  commands: {},
  tools: {
    github: (params) =>
      Effect.gen(function*() {
        const ctx = yield* PiToolContext
        const { action } = params
        const repo = yield* repoOf(action, params.owner, params.repo, ctx.cwd)
        yield* Effect.annotateCurrentSpan({ "github.action": action, "github.repo": `${repo.owner}/${repo.name}` })
        return yield* ACTIONS[action]({ action, params, repo, cwd: ctx.cwd })
      }).pipe(Effect.withSpan("github.tool")),
    github_write: (params) =>
      Effect.gen(function*() {
        const ctx = yield* PiToolContext
        const { action } = params
        const repo = yield* repoOf(action, params.owner, params.repo, ctx.cwd)
        yield* Effect.annotateCurrentSpan({ "github.action": action, "github.repo": `${repo.owner}/${repo.name}` })
        return yield* WRITES[action]({ action, params, repo, cwd: ctx.cwd })
      }).pipe(Effect.withSpan("github.write"))
  }
})
