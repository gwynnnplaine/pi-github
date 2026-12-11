/** comment: a comment on an issue, a PR or a discussion. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { entityOf, pullNumberOf, reply } from "../../actions/action.ts"
import { commentOnDiscussion, commentOnIssue } from "../../github/issueWrite.ts"
import { slug } from "../../github/repo.ts"
import type { Entity } from "../../github/thread.ts"
import { defineWrite, previewOf, toConfirm } from "../write.ts"

interface Request {
  /** `undefined`: the current branch's open PR. */
  readonly id: number | undefined
  readonly body: string
}

interface Plan {
  readonly repo: string
  readonly number: number
  readonly entity: Entity
  readonly body: string
}

const NAMES: Readonly<Record<Entity, string>> = { issue: "issue", pr: "PR", discussion: "discussion" }

export default defineWrite<Request, Plan>({
  parse: (params) =>
    params.body === undefined || params.body.trim() === ""
      ? Result.fail("body is required: the comment text, in markdown.")
      : Result.succeed({ id: params.id, body: params.body }),
  plan: Effect.fn("github.comment.plan")(function*(request, call) {
    const entity = request.id === undefined ? "pr" : yield* entityOf(call, { id: request.id, entity: undefined })
    const number = request.id === undefined ? yield* pullNumberOf(call, undefined) : request.id
    return toConfirm({ repo: slug(call.repo), number, entity, body: request.body })
  }),
  preview: (plan) => previewOf([`Comment on ${NAMES[plan.entity]} ${plan.repo}#${plan.number}`], [["Comment", plan.body]]),
  apply: Effect.fn("github.comment")(function*(plan, call) {
    const { repo, number, entity } = plan
    const url = entity === "discussion"
      ? yield* commentOnDiscussion(call.action, call.repo, number, plan.body)
      : yield* commentOnIssue(call.action, call.repo, number, plan.body)
    const where = url === undefined ? "" : ` ${url}`
    return reply(`Commented on ${NAMES[entity]} ${repo}#${number}:${where || " posted (GitHub returned no URL)"}`, { repo, number, entity, url })
  })
})
