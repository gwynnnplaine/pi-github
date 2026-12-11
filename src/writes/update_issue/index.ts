/** update_issue: title, body, state, labels and assignees of an issue, one request per kind of change. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { entityOf, InvalidRequest, reply } from "../../actions/action.ts"
import type { Field } from "../../github/gh.ts"
import { addIssueAssignees, patchIssue } from "../../github/issueWrite.ts"
import { slug } from "../../github/repo.ts"
import { addLabelsStep, removeLabelStep, runSteps, type Step } from "../steps.ts"
import { defineWrite, listFact, previewOf, toConfirm } from "../write.ts"

interface Request {
  readonly id: number
  readonly title: string | undefined
  readonly body: string | undefined
  readonly state: "open" | "closed" | undefined
  readonly addLabels: ReadonlyArray<string>
  readonly removeLabels: ReadonlyArray<string>
  readonly assignees: ReadonlyArray<string>
}

const CHANGES = "title, body, state, addLabels, removeLabels or assignees"

interface Plan extends Request {
  readonly repo: string
}

export default defineWrite<Request, Plan>({
  parse: (params) => {
    if (params.id === undefined) return Result.fail("id is required: the issue number.")
    const request: Request = {
      id: params.id,
      title: params.title,
      body: params.body,
      state: params.state,
      addLabels: params.addLabels ?? [],
      removeLabels: params.removeLabels ?? [],
      assignees: params.assignees ?? []
    }
    const isChange = request.title !== undefined || request.body !== undefined || request.state !== undefined ||
      request.addLabels.length > 0 || request.removeLabels.length > 0 || request.assignees.length > 0
    return isChange ? Result.succeed(request) : Result.fail(`nothing to change on #${params.id}: pass at least one of ${CHANGES}.`)
  },
  plan: Effect.fn("github.update_issue.plan")(function*(request, call) {
    const repo = slug(call.repo)
    const entity = yield* entityOf(call, { id: request.id, entity: undefined })
    if (entity === "pr") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${request.id} is a pull request; use update_pr to change it.` })
    }
    if (entity === "discussion") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${request.id} is a discussion, and update_issue does not change discussions.` })
    }
    return toConfirm({ ...request, repo })
  }),
  preview: (plan) =>
    previewOf([
      `Update issue ${plan.repo}#${plan.id}`,
      plan.title === undefined ? undefined : `Title: ${plan.title}`,
      plan.state === undefined ? undefined : `State: ${plan.state}`,
      listFact("Add labels", plan.addLabels),
      listFact("Remove labels", plan.removeLabels),
      listFact("Assign", plan.assignees)
    ], [["Body", plan.body]]),
  apply: Effect.fn("github.update_issue")(function*(request, call) {
    const { repo } = request
    const url = `https://github.com/${repo}/issues/${request.id}`
    const patch: ReadonlyArray<Field> = [
      ...(request.title === undefined ? [] : [["title", request.title] satisfies Field]),
      ...(request.body === undefined ? [] : [["body", request.body] satisfies Field]),
      ...(request.state === undefined ? [] : [["state", request.state] satisfies Field]),
      ...(request.state === "closed" ? [["state_reason", "completed"] satisfies Field] : [])
    ]
    const patched = [
      request.title === undefined ? undefined : "title",
      request.body === undefined ? undefined : "body",
      request.state === undefined ? undefined : `state ${request.state}`
    ].filter((part) => part !== undefined).join(", ")
    const steps: ReadonlyArray<Step> = [
      ...(patch.length === 0 ? [] : [{ label: `update ${patched}`, run: Effect.as(patchIssue(call.action, call.repo, request.id, patch), `updated ${patched}`) }]),
      ...(request.addLabels.length === 0 ? [] : [addLabelsStep(call, call.repo, request.id, request.addLabels)]),
      ...request.removeLabels.map((label) => removeLabelStep(call, call.repo, request.id, label)),
      ...(request.assignees.length === 0
        ? []
        : [{
          label: `assign ${request.assignees.join(", ")}`,
          run: Effect.as(addIssueAssignees(call.action, call.repo, request.id, request.assignees), `assigned ${request.assignees.join(", ")}`)
        }])
    ]
    const applied = yield* runSteps(call, { name: `${repo}#${request.id}`, url, readBack: `github format id ${request.id}` }, steps)
    return reply([`Updated issue ${repo}#${request.id}: ${url}`, ...applied.map((line) => `- ${line}`)].join("\n"), { repo, number: request.id, url, applied })
  })
})
