import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  fetchSize,
  InvalidRequest,
  type ListRequest,
  parseRequest,
  positionOf,
  renderList,
  type Repo,
  type Request,
  SEARCH_QUERY,
  searchOf,
  searchPageOf
} from "./core.ts"
import { defineProgram, PiApi, PiToolContext } from "./effect/program.ts"
import { spec } from "./spec.ts"

/** Each gh call; GitHub answers a search in well under 5 s. */
const TIMEOUT_MS = 30_000

/** A page of 100 results is under 200 KB of JSON; this bounds a runaway response. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

/** What gh's stderr says, read for the one thing the caller can do about it. */
const adviceFor = (stderr: string): string => {
  if (/gh auth login|not logged in|authentication/i.test(stderr)) return "Run `gh auth login`, then retry."
  if (/rate limit/i.test(stderr)) return "GitHub's rate limit is spent; retry after it resets (`gh api rate_limit` shows when)."
  if (/could not resolve to a repository|not found/i.test(stderr)) return "Check owner and repo, and that your gh account can see it."
  if (/ENOENT|command not found/i.test(stderr)) return "Install the GitHub CLI (https://cli.github.com) and put gh on PATH."
  return "Reads are safe to retry."
}

export class GhFailed extends Data.TaggedError("GhFailed")<{
  readonly operation: string
  readonly code: number
  readonly stderr: string
  readonly isKilled: boolean
}> {
  override get message() {
    const why = this.isKilled ? `stopped after ${TIMEOUT_MS / 1000} s or by an abort` : `gh exited ${this.code}`
    return `github ${this.operation}: ${why}: ${this.stderr.trim().slice(0, 500) || "(no stderr)"}. ${adviceFor(this.stderr)}`
  }
}

/** gh answered with output its schema does not describe: a GitHub or gh change this tool does not know. */
export class UnexpectedResponse extends Data.TaggedError("UnexpectedResponse")<{
  readonly operation: string
  readonly reason: string
}> {
  override get message() {
    return `github ${this.operation}: GitHub's answer did not decode (${this.reason.slice(0, 300)}). Retry once; if it repeats, this tool needs updating (\`gh --version\` helps the report).`
  }
}

/** No owner/repo in the call, and the working directory gave none. */
export class NoRepo extends Data.TaggedError("NoRepo")<{ readonly cwd: string; readonly stderr: string }> {
  override get message() {
    return `github: no owner/repo given, and ${this.cwd} is not in a repository with a GitHub remote (gh repo view: ${this.stderr.trim().slice(0, 200) || "no output"}). Pass owner and repo.`
  }
}

export type GithubError = InvalidRequest | GhFailed | UnexpectedResponse | NoRepo

/** The gh CLI. The seam tests replace. */
export class Gh extends Context.Service<Gh, {
  /** stdout of `gh <args>` run in `cwd`; fails on a nonzero exit, a timeout, or an abort. */
  readonly run: (operation: string, args: ReadonlyArray<string>, cwd?: string) => Effect.Effect<string, GhFailed>
}>()("github/Gh") {
  static readonly fromPi = (pi: ExtensionAPI) =>
    Gh.of({
      run: Effect.fn("github.gh")(function*(operation, args, cwd) {
        yield* Effect.annotateCurrentSpan({ "github.operation": operation, "gh.args": args.slice(0, 2).join(" ") })
        const result = yield* Effect.tryPromise({
          try: (signal) =>
            pi.exec("gh", [...args], {
              signal,
              timeout: TIMEOUT_MS,
              maxBuffer: MAX_OUTPUT_BYTES,
              ...(cwd === undefined ? {} : { cwd })
            }),
          catch: (cause) => new GhFailed({ operation, code: -1, stderr: String(cause), isKilled: false })
        })
        if (result.code !== 0 || result.killed) {
          return yield* new GhFailed({ operation, code: result.code, stderr: result.stderr, isKilled: result.killed })
        }
        return result.stdout
      })
    })

  static readonly layer = Layer.effect(Gh, Effect.map(PiApi, Gh.fromPi))
}

const RepoView = Schema.fromJsonString(Schema.Struct({ owner: Schema.Struct({ login: Schema.String }), name: Schema.String }))
const decodeRepoView = Schema.decodeUnknownResult(RepoView)

export type Reply = AgentToolResult<Record<string, unknown>>

/** The tool's actions over gh. */
export class Github extends Context.Service<Github, {
  readonly run: (request: Request, cwd: string) => Effect.Effect<Reply, GithubError>
}>()("github/Github") {
  static readonly make = Effect.fnUntraced(function*(gh: Gh["Service"]) {
    /** The repository of each working directory, read once: one gh round trip saved per later call. */
    const repos = yield* Ref.make<ReadonlyMap<string, Repo>>(new Map())

    const repoOf = Effect.fn("github.repo")(function*(given: Repo | undefined, cwd: string) {
      if (given !== undefined) return given
      const known = (yield* Ref.get(repos)).get(cwd)
      if (known !== undefined) return known
      const stdout = yield* gh.run("repo", ["repo", "view", "--json", "owner,name"], cwd).pipe(
        Effect.catchTag("GhFailed", (e) => Effect.fail(new NoRepo({ cwd, stderr: e.stderr })))
      )
      const view = decodeRepoView(stdout)
      if (Result.isFailure(view)) return yield* new UnexpectedResponse({ operation: "repo", reason: String(view.failure) })
      const repo: Repo = { owner: view.success.owner.login, name: view.success.name }
      yield* Ref.update(repos, (all) => new Map([...all, [cwd, repo]]))
      return repo
    })

    const list = Effect.fn("github.list")(function*(request: ListRequest, cwd: string) {
      const operation = request.of === "Issue" ? "list_issues" : "list_prs"
      const repo = yield* repoOf(request.repo, cwd)
      const search = searchOf(request, repo)
      const position = positionOf(request, search)
      if (Result.isFailure(position)) return yield* new InvalidRequest({ action: operation, reason: position.failure })
      yield* Effect.annotateCurrentSpan({ "github.search": search, "github.shown": position.success.shown })
      const args = [
        "api", "graphql",
        "-f", `query=${SEARCH_QUERY}`,
        "-f", `q=${search}`,
        "-F", `n=${fetchSize(position.success, request.perPage)}`,
        ...(position.success.after === undefined ? [] : ["-f", `after=${position.success.after}`])
      ]
      const stdout = yield* gh.run(operation, args)
      const page = searchPageOf(stdout)
      if (Result.isFailure(page)) return yield* new UnexpectedResponse({ operation, reason: page.failure })
      const out = renderList(request, repo, search, position.success, page.success)
      return {
        content: [{ type: "text" as const, text: out.text }],
        details: { repo: `${repo.owner}/${repo.name}`, search, total: out.total, shown: out.shown, cursor: out.cursor }
      }
    })

    return Github.of({ run: (request, cwd) => list(request, cwd) })
  })

  static readonly layer = Layer.effect(Github, Effect.flatMap(Gh, Github.make)).pipe(Layer.provide(Gh.layer))
}

export default defineProgram(spec, Github.layer, {
  events: {},
  commands: {},
  tools: {
    github: (params) =>
      Effect.gen(function*() {
        const ctx = yield* PiToolContext
        const request = yield* Effect.fromResult(parseRequest(params))
        return yield* Github.use((github) => github.run(request, ctx.cwd))
      })
  }
})
