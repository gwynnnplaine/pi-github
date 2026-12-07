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
import { Reads } from "../github/reads.ts"
import { type Repo, slug } from "../github/repo.ts"
import type { Entity, NoSuchThread } from "../github/thread.ts"
import { type Position, positionOf } from "../paging.ts"
import { type ActionName, DEFAULT_PER_PAGE, type GithubParams } from "../spec.ts"

export class InvalidRequest extends Data.TaggedError("InvalidRequest")<{
  readonly action: ActionName
  readonly reason: string
}> {
  override get message() {
    return `github ${this.action}: ${this.reason}`
  }
}

/** A thing the call names (an image, a change, a commit) is not there. */
export class NotFound extends Data.TaggedError("NotFound")<{
  readonly action: ActionName
  readonly what: string
  readonly hint: string
}> {
  override get message() {
    return `github ${this.action}: ${this.what} not found. ${this.hint}`
  }
}

/** A PR-only action got an issue or a discussion. */
export class NotAPullRequest extends Data.TaggedError("NotAPullRequest")<{
  readonly action: ActionName
  readonly repo: string
  readonly number: number
  readonly entity: Entity
}> {
  override get message() {
    return `github ${this.action}: ${this.repo}#${this.number} is ${this.entity === "issue" ? "an issue" : "a discussion"}, and ${this.action} reads pull requests only. Use format to read it.`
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

export type Services = Gh | Reads | Downloads

export type Reply = AgentToolResult<Record<string, unknown>>

export interface Call {
  readonly action: ActionName
  readonly params: GithubParams
  readonly repo: Repo
}

export interface Action<R> {
  /** The action's own request from the flat params; the message says what to fix. */
  readonly parse: (params: GithubParams) => Result.Result<R, string>
  readonly run: (request: R, call: Call) => Effect.Effect<Reply, ActionError, Services>
}

/** An action with its request type closed over: what the registry holds. */
export type Runnable = (call: Call) => Effect.Effect<Reply, ActionError, Services>

export const defineAction = <R>(action: Action<R>): Runnable => (call) =>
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
export const entityOf = (call: Call, target: Target) =>
  target.entity === undefined ? Effect.flatMap(Reads, (reads) => reads.entity(call.repo, target.id)) : Effect.succeed(target.entity)

/** Fails unless the target is a pull request. */
export const requirePull = (call: Call, target: Target) =>
  Effect.flatMap(entityOf(call, target), (entity) =>
    entity === "pr"
      ? Effect.void
      : Effect.fail(new NotAPullRequest({ action: call.action, repo: slug(call.repo), number: target.id, entity })))

/** `yyyy-mm-dd` of an ISO time, or "unknown date". */
export const day = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "unknown date")

export const who = (login: string | undefined): string => (login === undefined ? "@ghost" : `@${login}`)

/** Parses an ISO date or time; `undefined` when absent, a message when unreadable. */
export const parseTime = (name: string, raw: string | undefined): Result.Result<number | undefined, string> => {
  if (raw === undefined) return Result.succeed(undefined)
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? Result.succeed(ms) : Result.fail(`${name} "${raw}" is not an ISO date or time, such as 2026-12-01 or 2026-12-01T10:00:00Z.`)
}
