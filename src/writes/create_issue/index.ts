/** create_issue: opens an issue in one request. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { reply } from "../../actions/action.ts"
import type { Field } from "../../github/gh.ts"
import { openIssue } from "../../github/issueWrite.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, listFact, previewOf, toConfirm } from "../write.ts"

interface Request {
  readonly title: string
  readonly body: string | undefined
  readonly labels: ReadonlyArray<string>
  readonly assignees: ReadonlyArray<string>
}

interface Plan extends Request {
  readonly repo: string
}

export default defineWrite<Request, Plan>({
  parse: (params) =>
    params.title === undefined
      ? Result.fail("title is required: the new issue's title.")
      : Result.succeed({ title: params.title, body: params.body, labels: params.addLabels ?? [], assignees: params.assignees ?? [] }),
  plan: (request, call) => Effect.succeed(toConfirm({ ...request, repo: slug(call.repo) })),
  preview: (plan) =>
    previewOf([
      `Open an issue in ${plan.repo}`,
      `Title: ${plan.title}`,
      listFact("Labels", plan.labels),
      listFact("Assign", plan.assignees)
    ], [["Body", plan.body]]),
  apply: Effect.fn("github.create_issue")(function*(request, call) {
    const fields: ReadonlyArray<Field> = [
      ["title", request.title],
      ...(request.body === undefined ? [] : [["body", request.body] satisfies Field]),
      ...request.labels.map((label): Field => ["labels[]", label]),
      ...request.assignees.map((login): Field => ["assignees[]", login])
    ]
    const issue = yield* openIssue(call.action, call.repo, fields)
    const { repo } = request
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
