/** update_pr: title, body, state, draft status, labels and reviewers of a PR, step by step. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { WriteParams } from "../../spec.ts"
import { defineAction, parsePull, pullNumberOf, reply } from "../../actions/action.ts"
import { type Field, graphql, restSendIgnoring } from "../../github/gh.ts"
import { addLabelsStep, readPull, removeLabelStep, reviewersStep, runSteps, type Step, stepsDetails, stepsLines } from "../../github/pullWrite.ts"
import { slug } from "../../github/repo.ts"

interface Request {
  readonly id: number | undefined
  readonly title: string | undefined
  readonly body: string | undefined
  readonly state: "open" | "closed" | undefined
  readonly ready: boolean | undefined
  readonly addLabels: ReadonlyArray<string>
  readonly removeLabels: ReadonlyArray<string>
  readonly reviewers: ReadonlyArray<string>
}

const READY = "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }"
const DRAFT = "mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }"

export default defineAction<Request, WriteParams>({
  parse: (params) =>
    Result.flatMap(parsePull(params), ({ id }) => {
      const request: Request = {
        id,
        title: params.title,
        body: params.body,
        state: params.state,
        ready: params.ready,
        addLabels: params.addLabels ?? [],
        removeLabels: params.removeLabels ?? [],
        reviewers: params.reviewers ?? []
      }
      const isChange = request.title !== undefined || request.body !== undefined || request.state !== undefined || request.ready !== undefined ||
        request.addLabels.length > 0 || request.removeLabels.length > 0 || request.reviewers.length > 0
      return isChange
        ? Result.succeed(request)
        : Result.fail("no change requested: pass at least one of title, body, state, ready, addLabels, removeLabels, reviewers.")
    }),
  run: Effect.fn("github.update_pr")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* readPull(call.action, call.repo, number)
    const patch: ReadonlyArray<Field> = [
      ...(request.title === undefined ? [] : [["title", request.title] satisfies Field]),
      ...(request.body === undefined ? [] : [["body", request.body] satisfies Field]),
      ...(request.state === undefined ? [] : [["state", request.state] satisfies Field])
    ]
    const patched = [
      ...(request.title === undefined ? [] : ["title"]),
      ...(request.body === undefined ? [] : ["body"]),
      ...(request.state === undefined ? [] : [`state ${request.state}`])
    ].join(", ")
    const ready = request.ready
    const steps: ReadonlyArray<Step> = [
      ...(patch.length === 0
        ? []
        : [{
          label: `update ${patched}`,
          run: restSendIgnoring(call.action, "PATCH", `/repos/${repo}/pulls/${number}`, patch).pipe(Effect.as(`updated ${patched}`))
        }]),
      ...(ready === undefined
        ? []
        : [{
          label: ready ? "mark ready for review" : "convert to draft",
          run: ready === !pr.isDraft
            ? Effect.succeed(ready ? "was already ready for review" : "was already a draft")
            : graphql(call.action, ready ? READY : DRAFT, { id: pr.nodeId }, Schema.Unknown, "write").pipe(
              Effect.as(ready ? "marked ready for review" : "converted to draft")
            )
        }]),
      ...(request.addLabels.length === 0 ? [] : [addLabelsStep(call.action, call.repo, number, request.addLabels)]),
      ...request.removeLabels.map((label) => removeLabelStep(call.action, call.repo, number, label)),
      ...(request.reviewers.length === 0 ? [] : [reviewersStep(call.action, call.repo, number, request.reviewers)])
    ]
    const outcome = yield* runSteps(steps)
    if (outcome.failed !== undefined && outcome.applied.length === 0) return yield* outcome.failed.error
    const headline = outcome.failed === undefined
      ? `Updated ${repo}#${number}: ${pr.url}`
      : `Updated ${repo}#${number} only in part: ${pr.url}\nThe steps below ran in order; read the PR (github pr_overview) before retrying the failed one.`
    return reply([headline, ...stepsLines(outcome)].join("\n"), { repo, number, url: pr.url, ...stepsDetails(outcome) })
  })
})
