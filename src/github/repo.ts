import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import { decodeJson, Gh, type UnexpectedResponse } from "./gh.ts"

export interface Repo {
  readonly owner: string
  readonly name: string
}

export const slug = (repo: Repo): string => `${repo.owner}/${repo.name}`

/** No owner/repo in the call, and the working directory gave none. */
export class NoRepo extends Data.TaggedError("NoRepo")<{ readonly cwd: string; readonly stderr: string }> {
  override get message() {
    return `github: no owner/repo given, and ${this.cwd} is not in a repository with a GitHub remote (gh repo view: ${this.stderr.trim().slice(0, 200) || "no output"}). Pass owner and repo.`
  }
}

const RepoView = Schema.Struct({ owner: Schema.Struct({ login: Schema.String }), name: Schema.String })

/** The repository a call works on. */
export class Repos extends Context.Service<Repos, {
  /** `given`, else the repository of `cwd`, read once per directory: one gh round trip saved on each later call. */
  readonly resolve: (given: Repo | undefined, cwd: string) => Effect.Effect<Repo, NoRepo | UnexpectedResponse>
}>()("github/Repos") {
  static readonly make = Effect.gen(function*() {
    const gh = yield* Gh
    const known = yield* Ref.make<ReadonlyMap<string, Repo>>(new Map())
    return Repos.of({
      resolve: Effect.fn("github.repo")(function*(given, cwd) {
        if (given !== undefined) return given
        const cached = (yield* Ref.get(known)).get(cwd)
        if (cached !== undefined) return cached
        const view = yield* gh.run("repo", ["repo", "view", "--json", "owner,name"], cwd).pipe(
          Effect.catchTag("GhFailed", (e) => Effect.fail(new NoRepo({ cwd, stderr: e.stderr }))),
          Effect.flatMap(decodeJson("repo", RepoView))
        )
        const repo: Repo = { owner: view.owner.login, name: view.name }
        yield* Ref.update(known, (all) => new Map([...all, [cwd, repo]]))
        return repo
      })
    })
  })

  static readonly layer = Layer.effect(Repos, Repos.make)
}
