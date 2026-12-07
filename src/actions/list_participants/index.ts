/** list_participants: everyone in a thread, with their roles and how often they wrote. */
import * as Effect from "effect/Effect"
import { absurd } from "effect/Function"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import type { Entry } from "../../github/thread.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, entityOf, keyOf, parseTarget, perPageOf, reply, startOf, type Target, who } from "../action.ts"
import * as Result from "effect/Result"

export type Role = "author" | "reviewer" | "commenter"

export interface Participant {
  readonly login: string | undefined
  readonly roles: ReadonlyArray<Role>
  readonly count: number
}

const roleOf = (entry: Entry): Role => {
  switch (entry.kind) {
    case "issue":
    case "pull_request":
    case "discussion":
      return "author"
    case "review":
    case "review_comment":
      return "reviewer"
    case "issue_comment":
    case "discussion_comment":
    case "discussion_reply":
      return "commenter"
    default:
      return absurd(entry.kind)
  }
}

/** Participants, most entries first, then by login. */
export const participantsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Participant> => {
  const byLogin = new Map<string | undefined, { roles: Set<Role>; count: number }>()
  for (const entry of entries) {
    const row = byLogin.get(entry.author) ?? { roles: new Set<Role>(), count: 0 }
    row.roles.add(roleOf(entry))
    row.count += 1
    byLogin.set(entry.author, row)
  }
  return [...byLogin.entries()]
    .map(([login, row]) => ({ login, roles: [...row.roles].toSorted(), count: row.count }))
    .toSorted((a, b) => b.count - a.count || (a.login ?? "").localeCompare(b.login ?? ""))
}

export default defineAction<Target & { readonly perPage: number }>({
  parse: (params) => Result.map(parseTarget(params), (target) => ({ ...target, perPage: perPageOf(params) })),
  run: Effect.fn("github.participants")(function*(request, call) {
    const entity = yield* entityOf(call, request)
    const thread = yield* Effect.flatMap(Reads, (reads) => reads.thread(call.repo, entity, request.id))
    const all = participantsOf(thread.entries)
    const key = keyOf(call, `#${request.id}`)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: all.length,
      items: all.slice(position.shown, position.shown + request.perPage),
      header: (range) => [`# Participants in ${slug(call.repo)}#${request.id}: ${all.length}`, range],
      line: (p) => `- ${who(p.login)} · ${p.roles.join(", ")} · ${p.count} ${p.count === 1 ? "entry" : "entries"}`,
      empty: `${slug(call.repo)}#${request.id} has no participants.`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
