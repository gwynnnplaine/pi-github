/**
 * The contract each folder under src/actions implements: parse the flat
 * params into the action's own request, then run it. The registry
 * (./registry.ts) maps every action name to one, so a missing action is a
 * compile error.
 */
import type { AgentToolResult } from "@earendil-works/pi-coding-agent"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import type { Downloads, DownloadFailed } from "../github/download.ts"
import type { Gh, GhFailed, UnexpectedResponse } from "../github/gh.ts"
import * as Schema from "effect/Schema"
import { restGet } from "../github/gh.ts"
import { Reads } from "../github/reads.ts"
import { Git, type NoBranch, type NoRepo, type Repo, Repos, slug } from "../github/repo.ts"
import type { Entity, NoSuchThread } from "../github/thread.ts"
import { type Position, positionOf } from "../paging.ts"
import type { Watches } from "../watch/watches.ts"
import { type AnyActionName, DEFAULT_PER_PAGE, type GithubParams } from "../spec.ts"

export class InvalidRequest extends Data.TaggedError("InvalidRequest")<{
  readonly action: AnyActionName
  readonly reason: string
}> {
  override get message() {
    return `github ${this.action}: ${this.reason}`
  }
}

/** A thing the call names (an image, a change, a commit) is not there. */
export class NotFound extends Data.TaggedError("NotFound")<{
  readonly action: AnyActionName
  readonly what: string
  readonly hint: string
}> {
  override get message() {
    return `github ${this.action}: ${this.what} not found. ${this.hint}`
  }
}

/** A PR-only action got an issue or a discussion. */
export class NotAPullRequest extends Data.TaggedError("NotAPullRequest")<{
  readonly action: AnyActionName
  readonly repo: string
  readonly number: number
  readonly entity: Entity
}> {
  override get message() {
    return `github ${this.action}: ${this.repo}#${this.number} is ${this.entity === "issue" ? "an issue" : "a discussion"}, and ${this.action} reads pull requests only. Use format to read it.`
  }
}

/** One write step that did not happen, or whose outcome is unknown; `reason` is its error's own message. */
export interface FailedStep {
  readonly label: string
  readonly reason: string
}

/**
 * A write made of several requests stopped after changing something: the
 * error carries what was applied, so the agent never retries a step that
 * already happened or reports a change that did not.
 */
export class PartialWrite extends Data.TaggedError("PartialWrite")<{
  readonly action: AnyActionName
  /** What was being changed, such as `o/r#12`. */
  readonly subject: string
  readonly url: string | undefined
  readonly applied: ReadonlyArray<string>
  readonly failed: ReadonlyArray<FailedStep>
  readonly skipped: ReadonlyArray<string>
  /** The read that shows the current state, such as `github pr_overview id 12`. */
  readonly readBack: string
}> {
  override get message() {
    const failed = this.failed.map((f) => `${f.label} (${f.reason})`).join("; ")
    const skipped = this.skipped.length === 0 ? "" : ` Not attempted: ${this.skipped.join("; ")}.`
    return `github ${this.action}: ${this.subject} was changed only in part${this.url === undefined ? "" : ` (${this.url})`}. Applied: ${this.applied.join("; ") || "none"}. Failed: ${failed}.${skipped} Read it back with ${this.readBack} before retrying only what is missing.`
  }
}

export type ActionError =
  | InvalidRequest
  | NotFound
  | NotAPullRequest
  | NoSuchThread
  | GhFailed
  | UnexpectedResponse
  | DownloadFailed
  | NoBranch
  | NoRepo
  | PartialWrite

export type Services = Gh | Reads | Downloads | Git | Repos | Watches

export type Reply = AgentToolResult<Record<string, unknown>>

/** One call of either tool: `P` is its flat params (GithubParams or WriteParams). */
export interface Call<P = GithubParams> {
  readonly action: AnyActionName
  readonly params: P
  readonly repo: Repo
  /** Pi's working directory, where the current branch is read. */
  readonly cwd: string
}

export interface Action<R, P = GithubParams> {
  /** The action's own request from the flat params; the message says what to fix. */
  readonly parse: (params: P) => Result.Result<R, string>
  readonly run: (request: R, call: Call<P>) => Effect.Effect<Reply, ActionError, Services>
}

/** An action with its request type closed over: what the registry holds. */
export type Runnable<P = GithubParams> = (call: Call<P>) => Effect.Effect<Reply, ActionError, Services>

export const defineAction = <R, P = GithubParams>(action: Action<R, P>): Runnable<P> => (call) =>
  Result.match(action.parse(call.params), {
    onFailure: (reason) => Effect.fail(new InvalidRequest({ action: call.action, reason })),
    onSuccess: (request) => action.run(request, call)
  })

export const reply = (text: string, details: Record<string, unknown>): Reply => ({ content: [{ type: "text", text }], details })

export const perPageOf = (params: GithubParams): number => params.perPage ?? DEFAULT_PER_PAGE

/** What a cursor binds to: the action, the repository and every argument that shapes the list. */
export const keyOf = (call: Call, ...parts: ReadonlyArray<string | number | undefined>): string =>
  [call.action, slug(call.repo), ...parts.filter((p) => p !== undefined && p !== "")].join(" ")

/** Where the call's page starts, from its cursor. */
export const startOf = (call: Call, key: string): Effect.Effect<Position, InvalidRequest> =>
  Result.match(positionOf(call.params.cursor, key), {
    onFailure: (reason) => Effect.fail(new InvalidRequest({ action: call.action, reason })),
    onSuccess: Effect.succeed
  })

export interface Target {
  readonly id: number
  readonly entity: Entity | undefined
}

export const parseTarget = (params: GithubParams): Result.Result<Target, string> =>
  params.id === undefined
    ? Result.fail("id is required: the issue, PR or discussion number.")
    : Result.succeed({ id: params.id, entity: params.entity })

/** The target's entity: as given, else asked of GitHub (cached). */
export const entityOf = (call: Call<unknown>, target: Target) =>
  target.entity === undefined ? Effect.flatMap(Reads, (reads) => reads.entity(call.repo, target.id)) : Effect.succeed(target.entity)

/** Fails unless the target is a pull request. */
export const requirePull = (call: Call<unknown>, target: Target) =>
  Effect.flatMap(entityOf(call, target), (entity) =>
    entity === "pr"
      ? Effect.void
      : Effect.fail(new NotAPullRequest({ action: call.action, repo: slug(call.repo), number: target.id, entity })))

const OpenPulls = Schema.Array(Schema.Struct({ number: Schema.Int }))

/**
 * The PR a PR action works on: `id` when given (checked to be a PR), else the
 * open PR whose head is the current branch on origin's owner.
 */
export const pullNumberOf = Effect.fn("github.pull_number")(function*(call: Call<unknown>, id: number | undefined) {
  if (id !== undefined) {
    yield* requirePull(call, { id, entity: undefined })
    return id
  }
  const branch = yield* Effect.flatMap(Git, (git) => git.currentBranch(call.cwd))
  const origin = yield* Effect.flatMap(Repos, (repos) => repos.resolve(undefined, call.cwd))
  const head = `${origin.owner}:${branch}`
  const open = yield* restGet(call.action, `/repos/${call.repo.owner}/${call.repo.name}/pulls?state=open&head=${encodeURIComponent(head)}`, OpenPulls)
  const [first] = open
  if (first === undefined) {
    return yield* new NotFound({
      action: call.action,
      what: `an open PR from ${head} in ${slug(call.repo)}`,
      hint: "Pass id; in a fork whose PR targets the upstream, also pass the upstream's owner and repo. github_write create_pr opens one."
    })
  }
  yield* Effect.annotateCurrentSpan({ "github.branch": branch, "github.pr": first.number })
  return first.number
})

/** `id` as an optional PR number: PR actions fall back to the current branch's PR (see pullNumberOf). */
export const parsePull = (params: { readonly id?: number | undefined }): Result.Result<{ readonly id: number | undefined }, string> =>
  Result.succeed({ id: params.id })

/** `yyyy-mm-dd` of an ISO time, or "unknown date". */
export const day = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "unknown date")

export const who = (login: string | undefined): string => (login === undefined ? "@ghost" : `@${login}`)

/** Parses an ISO date or time; `undefined` when absent, a message when unreadable. */
export const parseTime = (name: string, raw: string | undefined): Result.Result<number | undefined, string> => {
  if (raw === undefined) return Result.succeed(undefined)
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? Result.succeed(ms) : Result.fail(`${name} "${raw}" is not an ISO date or time, such as 2026-12-01 or 2026-12-01T10:00:00Z.`)
}
