/** update_pr: title, body, state, draft status, labels and reviewers of a PR, step by step. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { parsePull, pullNumberOf, reply } from "../../actions/action.ts"
import { type Field, graphql, restSendIgnoring } from "../../github/gh.ts"
import { readPull, type WritablePull } from "../../github/pullWrite.ts"
import { addLabelsStep, removeLabelStep, reviewersStep, runSteps, type Step } from "../steps.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, done, listFact, previewOf, toConfirm } from "../write.ts"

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

interface Plan extends Request {
  readonly repo: string
  readonly number: number
  readonly pr: WritablePull
}

const READY = "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }"
const DRAFT = "mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }"

/** Whether `ready` asks for the state the PR is in already. */
const isReadyAsIs = (ready: boolean, pr: WritablePull): boolean => ready === !pr.isDraft

const readyFact = (ready: boolean | undefined, pr: WritablePull): string | undefined => {
  if (ready === undefined) return undefined
  if (isReadyAsIs(ready, pr)) return ready ? "Already ready for review: left as is" : "Already a draft: left as is"
  return ready ? "Mark ready for review" : "Convert to draft"
}

/** Only `ready` was asked for. */
const isReadyOnly = (request: Request): boolean =>
  request.ready !== undefined && request.title === undefined && request.body === undefined && request.state === undefined &&
  request.addLabels.length === 0 && request.removeLabels.length === 0 && request.reviewers.length === 0

export default defineWrite<Request, Plan>({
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
  plan: Effect.fn("github.update_pr.plan")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* readPull(call.action, call.repo, number)
    if (isReadyOnly(request) && request.ready !== undefined && isReadyAsIs(request.ready, pr)) {
      return done(reply(`${repo}#${number} is ${request.ready ? "ready for review" : "a draft"} already: ${pr.url}\nNothing was changed.`, {
        repo,
        number,
        url: pr.url,
        applied: []
      }))
    }
    return toConfirm({ ...request, repo, number, pr })
  }),
  preview: (plan) =>
    previewOf([
      `Update ${plan.repo}#${plan.number}`,
      plan.title === undefined ? undefined : `Title: ${plan.title}`,
      plan.state === undefined ? undefined : `State: ${plan.state}`,
      readyFact(plan.ready, plan.pr),
      listFact("Add labels", plan.addLabels),
      listFact("Remove labels", plan.removeLabels),
      listFact("Request review from", plan.reviewers)
    ], [["Body", plan.body]]),
  apply: Effect.fn("github.update_pr")(function*(plan, call) {
    const { repo, number, pr } = plan
    const patch: ReadonlyArray<Field> = [
      ...(plan.title === undefined ? [] : [["title", plan.title] satisfies Field]),
      ...(plan.body === undefined ? [] : [["body", plan.body] satisfies Field]),
      ...(plan.state === undefined ? [] : [["state", plan.state] satisfies Field])
    ]
    const patched = [
      ...(plan.title === undefined ? [] : ["title"]),
      ...(plan.body === undefined ? [] : ["body"]),
      ...(plan.state === undefined ? [] : [`state ${plan.state}`])
    ].join(", ")
    const ready = plan.ready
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
          run: isReadyAsIs(ready, pr)
            ? Effect.succeed(ready ? "was already ready for review" : "was already a draft")
            : graphql(call.action, ready ? READY : DRAFT, { id: pr.nodeId }, Schema.Unknown, "write").pipe(
              Effect.as(ready ? "marked ready for review" : "converted to draft")
            )
        }]),
      ...(plan.addLabels.length === 0 ? [] : [addLabelsStep(call, call.repo, number, plan.addLabels)]),
      ...plan.removeLabels.map((label) => removeLabelStep(call, call.repo, number, label)),
      ...(plan.reviewers.length === 0 ? [] : [reviewersStep(call, call.repo, number, plan.reviewers)])
    ]
    const applied = yield* runSteps(call, { name: `${repo}#${number}`, url: pr.url, readBack: `github pr_overview id ${number}` }, steps)
    return reply([`Updated ${repo}#${number}: ${pr.url}`, ...applied.map((line) => `- ${line}`)].join("\n"), { repo, number, url: pr.url, applied })
  })
})
