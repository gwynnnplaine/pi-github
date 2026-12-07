import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { PiApi } from "../effect/program.ts"

export interface Repo {
  readonly owner: string
  readonly name: string
}

export const slug = (repo: Repo): string => `${repo.owner}/${repo.name}`

/** No owner/repo in the call, and the working directory's `origin` named none. */
export class NoRepo extends Data.TaggedError("NoRepo")<{ readonly cwd: string; readonly reason: string }> {
  override get message() {
    return `github: no owner/repo given, and the repository could not be read from git remote origin in ${this.cwd}: ${this.reason}. Pass owner and repo, or run Pi in a clone whose origin is on github.com.`
  }
}

const REMOTE_FORMS: ReadonlyArray<RegExp> = [
  /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i,
  /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i
]

/** The github.com repository a remote URL names (HTTPS, SSH or scp form); `undefined` for any other host. */
export const parseRemote = (url: string): Repo | undefined => {
  const trimmed = url.trim()
  for (const form of REMOTE_FORMS) {
    const [, owner, name] = form.exec(trimmed) ?? []
    if (owner !== undefined && name !== undefined) return { owner, name }
  }
  return undefined
}

/** A PR action got no id, and the working directory has no branch to find its PR by. */
export class NoBranch extends Data.TaggedError("NoBranch")<{ readonly cwd: string; readonly reason: string }> {
  override get message() {
    return `github: no PR id given, and no current branch in ${this.cwd} to find one by: ${this.reason}. Pass id.`
  }
}

/** The git questions the tool asks of the working directory. */
export class Git extends Context.Service<Git, {
  /** `git remote get-url origin` in `cwd`; fails when there is no repository or no origin. */
  readonly originUrl: (cwd: string) => Effect.Effect<string, NoRepo>
  /** The checked-out branch in `cwd`; fails on a detached HEAD or outside a repository. */
  readonly currentBranch: (cwd: string) => Effect.Effect<string, NoBranch>
}>()("github/Git") {
  static readonly fromPi = (pi: ExtensionAPI) =>
    Git.of({
      originUrl: (cwd) =>
        Effect.tryPromise({
          try: (signal) => pi.exec("git", ["remote", "get-url", "origin"], { cwd, signal, timeout: 10_000 }),
          catch: (cause) => new NoRepo({ cwd, reason: `git did not run: ${String(cause)}` })
        }).pipe(
          Effect.flatMap((result) =>
            result.code === 0
              ? Effect.succeed(result.stdout)
              : Effect.fail(new NoRepo({ cwd, reason: result.stderr.trim().slice(0, 200) || `git exited ${result.code}` })))
        ),
      currentBranch: (cwd) =>
        Effect.tryPromise({
          try: (signal) => pi.exec("git", ["branch", "--show-current"], { cwd, signal, timeout: 10_000 }),
          catch: (cause) => new NoBranch({ cwd, reason: `git did not run: ${String(cause)}` })
        }).pipe(
          Effect.flatMap((result) => {
            const branch = result.stdout.trim()
            if (result.code !== 0) return Effect.fail(new NoBranch({ cwd, reason: result.stderr.trim().slice(0, 200) || `git exited ${result.code}` }))
            return branch === "" ? Effect.fail(new NoBranch({ cwd, reason: "HEAD is detached" })) : Effect.succeed(branch)
          })
        )
    })

  static readonly layer = Layer.effect(Git, Effect.map(PiApi, Git.fromPi))
}

/**
 * The repository a call works on: the one given, else `origin`'s. In a fork
 * that is the fork itself, whatever `gh repo set-default` says.
 */
export class Repos extends Context.Service<Repos, {
  /** `given`, else origin's repository in `cwd`, read once per directory. */
  readonly resolve: (given: Repo | undefined, cwd: string) => Effect.Effect<Repo, NoRepo>
}>()("github/Repos") {
  static readonly make = Effect.gen(function*() {
    const git = yield* Git
    const known = yield* Ref.make<ReadonlyMap<string, Repo>>(new Map())
    return Repos.of({
      resolve: Effect.fn("github.repo")(function*(given, cwd) {
        if (given !== undefined) return given
        const cached = (yield* Ref.get(known)).get(cwd)
        if (cached !== undefined) return cached
        const url = yield* git.originUrl(cwd)
        const repo = parseRemote(url)
        if (repo === undefined) return yield* new NoRepo({ cwd, reason: `origin is ${url.trim()}, not a github.com repository` })
        yield* Ref.update(known, (all) => new Map([...all, [cwd, repo]]))
        return repo
      })
    })
  })

  static readonly layer = Layer.effect(Repos, Repos.make)
}
