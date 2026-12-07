/**
 * Reads several actions share, cached for a minute: paging a thread or a PR's
 * files reads GitHub once, not once per page. A failed read is not cached.
 */
import * as Cache from "effect/Cache"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import { type GhFailed, type UnexpectedResponse } from "./gh.ts"
import { type Change, fetchChanges } from "./pull.ts"
import type { Repo } from "./repo.ts"
import { type Entity, entityOf, fetchThread, type Thread, type ThreadError } from "./thread.ts"

/** Long enough to page through a thread, short enough that new comments show up. */
const TIME_TO_LIVE = Duration.minutes(1)

/** Threads and file lists kept at once; a large PR's file list is a few MB. */
const CAPACITY = 32

const ttl = (exit: Exit.Exit<unknown, unknown>) => (Exit.isSuccess(exit) ? TIME_TO_LIVE : Duration.zero)

const keyOf = (repo: Repo, rest: string) => `${repo.owner}/${repo.name}#${rest}`

const split = (key: string): [Repo, string] => {
  const [slug = "", rest = ""] = key.split("#")
  const [owner = "", name = ""] = slug.split("/")
  return [{ owner, name }, rest]
}

const isEntity = (text: string): text is Entity => text === "issue" || text === "pr" || text === "discussion"

export class Reads extends Context.Service<Reads, {
  readonly entity: (repo: Repo, number: number) => Effect.Effect<Entity, GhFailed | UnexpectedResponse>
  readonly thread: (repo: Repo, entity: Entity, number: number) => Effect.Effect<Thread, ThreadError>
  readonly changes: (repo: Repo, number: number) => Effect.Effect<ReadonlyArray<Change>, GhFailed | UnexpectedResponse>
}>()("github/Reads") {
  static readonly make = Effect.gen(function*() {
    const entities = yield* Cache.makeWith((key: string) => {
      const [repo, rest] = split(key)
      return entityOf(repo, Number(rest))
    }, { capacity: 256, timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.hours(1) : Duration.zero) })
    const threads = yield* Cache.makeWith((key: string) => {
      const [repo, rest] = split(key)
      const [entity = "", number = "0"] = rest.split(":")
      return fetchThread(repo, isEntity(entity) ? entity : "issue", Number(number))
    }, { capacity: CAPACITY, timeToLive: ttl })
    const files = yield* Cache.makeWith((key: string) => {
      const [repo, rest] = split(key)
      return fetchChanges("list_changes", repo, Number(rest))
    }, { capacity: CAPACITY, timeToLive: ttl })
    return Reads.of({
      entity: (repo, number) => Cache.get(entities, keyOf(repo, String(number))),
      thread: (repo, entity, number) => Cache.get(threads, keyOf(repo, `${entity}:${number}`)),
      changes: (repo, number) => Cache.get(files, keyOf(repo, String(number)))
    })
  })

  static readonly layer = Layer.effect(Reads, Reads.make)
}
