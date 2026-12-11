/** comment: a comment on an issue, a PR or a discussion. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { entityOf, pullNumberOf, reply } from "../../actions/action.ts"
import { commentOnDiscussion, commentOnIssue } from "../../github/issueWrite.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, previewOf, pullTarget } from "../write.ts"

interface Request {
  /** `undefined`: the current branch's open PR. */
  readonly id: number | undefined
  readonly body: string
}

export default defineWrite<Request>({
  parse: (params) =>
    params.body === undefined || params.body.trim() === ""
      ? Result.fail("body is required: the comment text, in markdown.")
      : Result.succeed({ id: params.id, body: params.body }),
  preview: (request, call) => previewOf([`Comment on ${pullTarget(call, request.id)}`], [["Comment", request.body]]),
  run: Effect.fn("github.comment")(function*(request, call) {
    const repo = slug(call.repo)
    const entity = request.id === undefined ? "pr" : yield* entityOf(call, { id: request.id, entity: undefined })
    const number = request.id === undefined ? yield* pullNumberOf(call, undefined) : request.id
    const url = entity === "discussion"
      ? yield* commentOnDiscussion(call.action, call.repo, number, request.body)
      : yield* commentOnIssue(call.action, call.repo, number, request.body)
    const where = url === undefined ? "" : ` ${url}`
    return reply(`Commented on ${entity === "discussion" ? "discussion" : entity === "pr" ? "PR" : "issue"} ${repo}#${number}:${where || " posted (GitHub returned no URL)"}`, {
      repo,
      number,
      entity,
      url
    })
  })
})
