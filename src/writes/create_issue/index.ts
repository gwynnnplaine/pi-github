/** create_issue: opens an issue in one request. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { defineAction, reply } from "../../actions/action.ts"
import type { Field } from "../../github/gh.ts"
import { openIssue } from "../../github/issueWrite.ts"
import { slug } from "../../github/repo.ts"
import type { WriteParams } from "../../spec.ts"

interface Request {
  readonly title: string
  readonly body: string | undefined
  readonly labels: ReadonlyArray<string>
  readonly assignees: ReadonlyArray<string>
}

export default defineAction<Request, WriteParams>({
  parse: (params) =>
    params.title === undefined
      ? Result.fail("title is required: the new issue's title.")
      : Result.succeed({ title: params.title, body: params.body, labels: params.addLabels ?? [], assignees: params.assignees ?? [] }),
  run: Effect.fn("github.create_issue")(function*(request, call) {
    const fields: ReadonlyArray<Field> = [
      ["title", request.title],
      ...(request.body === undefined ? [] : [["body", request.body] satisfies Field]),
      ...request.labels.map((label): Field => ["labels[]", label]),
      ...request.assignees.map((login): Field => ["assignees[]", login])
    ]
    const issue = yield* openIssue(call.action, call.repo, fields)
    const repo = slug(call.repo)
    const extras = [
      request.labels.length > 0 ? `labels ${request.labels.join(", ")}` : undefined,
      request.assignees.length > 0 ? `assigned to ${request.assignees.join(", ")}` : undefined
    ].filter((part) => part !== undefined)
    return reply(`Created issue ${repo}#${issue.number}: ${issue.html_url}${extras.length === 0 ? "" : ` (${extras.join("; ")})`}`, {
      repo,
      number: issue.number,
      url: issue.html_url,
      labels: request.labels,
      assignees: request.assignees
    })
  })
})
