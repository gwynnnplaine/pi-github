/**
 * The interpreter: resolve the repository, look the action up in the
 * registry, run it with the services it needs. Loaded with `import()` on the
 * first call (see ./effect/manifest.ts).
 */
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { InvalidRequest } from "./actions/action.ts"
import { ACTIONS } from "./actions/registry.ts"
import { WRITES } from "./writes/registry.ts"
import { defineProgram, PiApi, PiToolContext } from "./effect/program.ts"
import { Downloads } from "./github/download.ts"
import { Gh } from "./github/gh.ts"
import { Reads } from "./github/reads.ts"
import { Git, Repos } from "./github/repo.ts"
import type { AnyActionName } from "./spec.ts"
import { spec } from "./spec.ts"

const GhLive = Layer.effect(Gh, Effect.map(PiApi, Gh.fromPi))

export const ServicesLive = Layer.mergeAll(Repos.layer.pipe(Layer.provideMerge(Git.layer)), Reads.layer).pipe(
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
  events: {},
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
