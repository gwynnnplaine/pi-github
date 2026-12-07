/** update_issue: title, body, state, labels and assignees of an issue, one request per kind of change. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { defineAction, entityOf, InvalidRequest, reply } from "../../actions/action.ts"
import type { Field, Gh, GhFailed, UnexpectedResponse } from "../../github/gh.ts"
import { addIssueAssignees, addIssueLabels, patchIssue, removeIssueLabel } from "../../github/issueWrite.ts"
import { slug } from "../../github/repo.ts"
import type { WriteParams } from "../../spec.ts"

interface Request {
  readonly id: number
  readonly title: string | undefined
  readonly body: string | undefined
  readonly state: "open" | "closed" | undefined
  readonly addLabels: ReadonlyArray<string>
  readonly removeLabels: ReadonlyArray<string>
  readonly assignees: ReadonlyArray<string>
}

/** One request of the update: what it reports when it ran, and the issue URL if the answer carried it. */
interface Step {
  readonly done: Effect.Effect<{ readonly said: string; readonly url?: string | undefined }, GhFailed | UnexpectedResponse, Gh>
}

const CHANGES = "title, body, state, addLabels, removeLabels or assignees"

export default defineAction<Request, WriteParams>({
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
  run: Effect.fn("github.update_issue")(function*(request, call) {
    const repo = slug(call.repo)
    const entity = yield* entityOf(call, { id: request.id, entity: undefined })
    if (entity === "pr") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${request.id} is a pull request; use update_pr to change it.` })
    }
    if (entity === "discussion") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${request.id} is a discussion, and update_issue does not change discussions.` })
    }
    const fallbackUrl = `https://github.com/${repo}/issues/${request.id}`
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
    ].filter((part) => part !== undefined)
    const steps: ReadonlyArray<Step> = [
      ...(patch.length === 0
        ? []
        : [{
          done: Effect.map(patchIssue(call.action, call.repo, request.id, patch), (url) => ({ said: `updated ${patched.join(", ")}`, url }))
        }]),
      ...(request.addLabels.length === 0
        ? []
        : [{
          done: Effect.as(addIssueLabels(call.action, call.repo, request.id, request.addLabels), { said: `added labels ${request.addLabels.join(", ")}` })
        }]),
      ...request.removeLabels.map((label): Step => ({
        done: removeIssueLabel(call.action, call.repo, request.id, label).pipe(
          Effect.as({ said: `removed label ${label}` }),
          Effect.catchTag("GhFailed", (error) =>
            error.isNotFound ? Effect.succeed({ said: `label ${label} was not set, so nothing to remove` }) : Effect.fail(error))
        )
      })),
      ...(request.assignees.length === 0
        ? []
        : [{
          done: Effect.as(addIssueAssignees(call.action, call.repo, request.id, request.assignees), { said: `assigned ${request.assignees.join(", ")}` })
        }])
    ]
    const applied: Array<string> = []
    let url = fallbackUrl
    for (const step of steps) {
      const outcome = yield* Effect.result(step.done)
      if (Result.isFailure(outcome)) {
        if (applied.length === 0) return yield* Effect.fail(outcome.failure)
        return reply(
          `Update of ${repo}#${request.id} stopped part-way (${url}). Applied before the failure: ${applied.join("; ")}. Not applied: this step and any after it. The failed step: ${outcome.failure.message}`,
          { repo, number: request.id, url, applied, isPartial: true }
        )
      }
      applied.push(outcome.success.said)
      url = outcome.success.url ?? url
    }
    return reply(`Updated issue ${repo}#${request.id} (${url}): ${applied.join("; ")}.`, { repo, number: request.id, url, applied, isPartial: false })
  })
})
