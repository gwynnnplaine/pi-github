/** merge_pr: merges a PR now, or turns on auto-merge, only if its head is the one the caller read. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { absurd } from "effect/Function"
import type { WriteParams } from "../../spec.ts"
import { defineAction, InvalidRequest, parsePull, pullNumberOf, reply } from "../../actions/action.ts"
import { graphql, restSend } from "../../github/gh.ts"
import { type MergeMethod, parseHeadSha, readPull, readRepoSettings, requireHead } from "../../github/pullWrite.ts"
import { slug } from "../../github/repo.ts"

interface Request {
  readonly id: number | undefined
  readonly expectedHeadSha: string
  readonly method: MergeMethod | undefined
  readonly isAuto: boolean
}

const Merged = Schema.Struct({ sha: Schema.String, merged: Schema.Boolean, message: Schema.String })

const AUTO_MERGE =
  "mutation($id: ID!, $method: PullRequestMergeMethod!, $oid: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $oid }) { pullRequest { number } } }"

const graphqlMethod = (method: MergeMethod): "MERGE" | "SQUASH" | "REBASE" => {
  switch (method) {
    case "merge":
      return "MERGE"
    case "squash":
      return "SQUASH"
    case "rebase":
      return "REBASE"
    default:
      return absurd(method)
  }
}

export default defineAction<Request, WriteParams>({
  parse: (params) =>
    Result.flatMap(parsePull(params), ({ id }) =>
      params.expectedHeadSha === undefined
        ? Result.fail("expectedHeadSha is required: read the PR with github pr_overview and pass the head SHA it prints, so a PR that moved is not merged unseen.")
        : Result.map(parseHeadSha(params.expectedHeadSha), (expectedHeadSha) => ({ id, expectedHeadSha, method: params.method, isAuto: params.auto ?? false }))),
  run: Effect.fn("github.merge_pr")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* readPull(call.action, call.repo, number)
    if (pr.state !== "open") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${number} is ${pr.state}, not open, so it cannot be merged: ${pr.url}. Nothing was changed.` })
    }
    yield* requireHead(call.action, call.repo, pr, request.expectedHeadSha)
    const method = request.method ?? (yield* readRepoSettings(call.action, call.repo)).defaultMethod
    if (request.isAuto) {
      yield* graphql(call.action, AUTO_MERGE, { id: pr.nodeId, method: graphqlMethod(method), oid: pr.headSha }, Schema.Unknown, "write")
      return reply(
        `Enabled auto-merge (${method}) on ${repo}#${number} at ${pr.headSha.slice(0, 7)}: ${pr.url}\nGitHub merges it when the required checks and reviews pass; nothing is merged yet.`,
        { repo, number, url: pr.url, method, headSha: pr.headSha, isAuto: true, isMerged: false }
      )
    }
    const merged = yield* restSend(call.action, "PUT", `/repos/${repo}/pulls/${number}/merge`, [["sha", pr.headSha], ["merge_method", method]], Merged)
    return reply(`Merged ${repo}#${number} (${method}) at ${pr.headSha.slice(0, 7)}: ${pr.url}\nMerge commit ${merged.sha}.`, {
      repo,
      number,
      url: pr.url,
      method,
      headSha: pr.headSha,
      mergeSha: merged.sha,
      isAuto: false,
      isMerged: merged.merged
    })
  })
})
