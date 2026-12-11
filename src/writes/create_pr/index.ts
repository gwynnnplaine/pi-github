/** create_pr: opens a PR from a pushed branch, then adds labels and reviewers. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { InvalidRequest, reply } from "../../actions/action.ts"
import { GhFailed, restGet, restSend } from "../../github/gh.ts"
import { readDefaultBranch } from "../../github/pullWrite.ts"
import { addLabelsStep, reviewersStep, runSteps, type Step } from "../steps.ts"
import { Git, slug } from "../../github/repo.ts"
import { defineWrite, listFact, previewOf } from "../write.ts"

interface Request {
  readonly title: string
  readonly body: string
  readonly head: string | undefined
  readonly base: string | undefined
  readonly isDraft: boolean
  readonly labels: ReadonlyArray<string>
  readonly reviewers: ReadonlyArray<string>
}

const OpenPulls = Schema.Array(Schema.Struct({ number: Schema.Int, html_url: Schema.String }))
const Created = Schema.Struct({ number: Schema.Int, html_url: Schema.String })

const NOT_PUSHED = /HTTP 422/

export default defineWrite<Request>({
  parse: (params) =>
    params.title === undefined
      ? Result.fail("title is required: the new PR's title.")
      : Result.succeed({
        title: params.title,
        body: params.body ?? "",
        head: params.head,
        base: params.base,
        isDraft: params.draft ?? false,
        labels: params.addLabels ?? [],
        reviewers: params.reviewers ?? []
      }),
  preview: (request, call) =>
    previewOf([
      `Open a ${request.isDraft ? "draft " : ""}PR in ${slug(call.repo)} from ${request.head ?? "the current branch"} into ${request.base ?? "the default branch"}`,
      `Title: ${request.title}`,
      listFact("Labels", request.labels),
      listFact("Reviewers", request.reviewers)
    ], [["Body", request.body === "" ? undefined : request.body]]),
  run: Effect.fn("github.create_pr")(function*(request, call) {
    const repo = slug(call.repo)
    const path = `/repos/${repo}`
    const head = request.head ?? (yield* Effect.flatMap(Git, (git) => git.currentBranch(call.cwd)))
    const colon = head.indexOf(":")
    const headOwner = colon === -1 ? call.repo.owner : head.slice(0, colon)
    const branch = colon === -1 ? head : head.slice(colon + 1)
    const open = yield* restGet(call.action, `${path}/pulls?state=open&head=${encodeURIComponent(`${headOwner}:${branch}`)}`, OpenPulls)
    const [existing] = open
    if (existing !== undefined) {
      return reply(`${repo}#${existing.number} is already open from ${headOwner}:${branch}: ${existing.html_url}\nNothing was changed.`, {
        repo,
        number: existing.number,
        url: existing.html_url,
        head: `${headOwner}:${branch}`,
        isCreated: false
      })
    }
    const base = request.base ?? (yield* readDefaultBranch(call.action, call.repo))
    const created = yield* restSend(call.action, "POST", `${path}/pulls`, [
      ["title", request.title],
      ["body", request.body],
      ["head", head],
      ["base", base],
      ["draft", request.isDraft]
    ], Created).pipe(
      Effect.mapError((error) =>
        error instanceof GhFailed && NOT_PUSHED.test(error.stderr) && /head|No commits between/i.test(error.stderr)
          ? new InvalidRequest({
            action: call.action,
            reason: `GitHub refused ${head} as the head of a PR into ${base} in ${repo} (${error.stderr.trim().slice(0, 300)}). Nothing was created. If the branch is not on GitHub, push it first: git push -u origin ${branch}; then retry.`
          })
          : error)
    )
    const opened = `opened ${repo}#${created.number} (${head} into ${base}${request.isDraft ? ", draft" : ""})`
    const steps: ReadonlyArray<Step> = [
      ...(request.labels.length === 0 ? [] : [addLabelsStep(call, call.repo, created.number, request.labels)]),
      ...(request.reviewers.length === 0 ? [] : [reviewersStep(call, call.repo, created.number, request.reviewers)])
    ]
    const [, ...followUps] = yield* runSteps(
      call,
      { name: `${repo}#${created.number}`, url: created.html_url, readBack: `github pr_overview id ${created.number}` },
      steps,
      [opened]
    )
    return reply([`Opened ${repo}#${created.number} (${head} into ${base}${request.isDraft ? ", draft" : ""}): ${created.html_url}`, ...followUps.map((line) => `- ${line}`)].join("\n"), {
      repo,
      number: created.number,
      url: created.html_url,
      head,
      base,
      isDraft: request.isDraft,
      isCreated: true,
      applied: followUps
    })
  })
})
