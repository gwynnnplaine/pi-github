/** update_pr: title, body, state, draft status, labels and reviewers of a PR, step by step. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { parsePull, pullNumberOf, reply } from "../../actions/action.ts"
import { type Field, graphql, restSendIgnoring } from "../../github/gh.ts"
import { readPull } from "../../github/pullWrite.ts"
import { addLabelsStep, removeLabelStep, reviewersStep, runSteps, type Step } from "../steps.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, listFact, previewOf, pullTarget } from "../write.ts"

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

const readyFact = (ready: boolean | undefined): string | undefined => {
  if (ready === undefined) return undefined
  return ready ? "Mark ready for review" : "Convert to draft"
}

export default defineWrite<Request>({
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
  preview: (request, call) =>
    previewOf([
      `Update ${pullTarget(call, request.id)}`,
      request.title === undefined ? undefined : `Title: ${request.title}`,
      request.state === undefined ? undefined : `State: ${request.state}`,
      readyFact(request.ready),
      listFact("Add labels", request.addLabels),
      listFact("Remove labels", request.removeLabels),
      listFact("Request review from", request.reviewers)
    ], [["Body", request.body]]),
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
      ...(request.addLabels.length === 0 ? [] : [addLabelsStep(call, call.repo, number, request.addLabels)]),
      ...request.removeLabels.map((label) => removeLabelStep(call, call.repo, number, label)),
      ...(request.reviewers.length === 0 ? [] : [reviewersStep(call, call.repo, number, request.reviewers)])
    ]
    const applied = yield* runSteps(call, { name: `${repo}#${number}`, url: pr.url, readBack: `github pr_overview id ${number}` }, steps)
    return reply([`Updated ${repo}#${number}: ${pr.url}`, ...applied.map((line) => `- ${line}`)].join("\n"), { repo, number, url: pr.url, applied })
  })
})
