/**
 * merge_pr: merges a PR now, adds it to its merge queue, or turns on
 * auto-merge, only if its head is the one the caller read and only with a
 * method the repository and its base branch's rules allow.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { absurd } from "effect/Function"
import type { AnyActionName } from "../../spec.ts"
import { InvalidRequest, parsePull, pullNumberOf, reply } from "../../actions/action.ts"
import { graphql, restSend, UnexpectedResponse } from "../../github/gh.ts"
import { fetchMergePolicy, type MergeMethod, type MergePolicy } from "../../github/mergePolicy.ts"
import { parseHeadSha, readPull, requireHead, type WritablePull } from "../../github/pullWrite.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, previewOf, toConfirm } from "../write.ts"

interface Request {
  readonly id: number | undefined
  readonly expectedHeadSha: string
  readonly method: MergeMethod | undefined
  readonly isAuto: boolean
}

const Merged = Schema.Struct({ sha: Schema.String, merged: Schema.Boolean, message: Schema.String })

const AUTO_MERGE =
  "mutation($id: ID!, $method: PullRequestMergeMethod!, $oid: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $oid }) { pullRequest { number } } }"

/** On a queued branch the queue picks the method, so auto-merge names none. */
const AUTO_MERGE_QUEUED =
  "mutation($id: ID!, $oid: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $oid }) { pullRequest { number } } }"

const ENQUEUE = "mutation($id: ID!, $oid: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $oid }) { mergeQueueEntry { position } } }"

const Enqueued = Schema.Struct({
  data: Schema.Struct({ enqueuePullRequest: Schema.NullOr(Schema.Struct({ mergeQueueEntry: Schema.NullOr(Schema.Struct({ position: Schema.Int })) })) })
})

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

const allowedText = (policy: MergePolicy): string => {
  const methods = policy.allowed.map((m) => (m === policy.defaultMethod ? `${m} (default)` : m)).join(", ")
  return policy.limits.length === 0 ? methods : `${methods} (${policy.limits.join("; ")})`
}

/** The method to merge with: the one asked for when allowed, else the policy's default. */
const methodOf = (request: Request, policy: MergePolicy, pr: WritablePull, repo: string, action: AnyActionName) => {
  if (policy.defaultMethod === undefined) {
    return Effect.fail(new InvalidRequest({
      action,
      reason: `no merge method is allowed on ${repo}#${pr.number} into ${pr.baseRef} (${policy.limits.join("; ")}). Ask a repository admin to allow one. Nothing was changed.`
    }))
  }
  if (request.method === undefined) return Effect.succeed(policy.defaultMethod)
  return policy.allowed.includes(request.method)
    ? Effect.succeed(request.method)
    : Effect.fail(new InvalidRequest({
      action,
      reason: `${repo}#${pr.number} cannot be merged with ${request.method}: allowed are ${allowedText(policy)}. Pass one of those as method, or leave it out for the default. Nothing was changed.`
    }))
}

const afterMerge = (policy: MergePolicy, pr: WritablePull): string =>
  policy.isBranchDeletedOnMerge ? `\nGitHub deletes the head branch ${pr.headRef} after the merge.` : ""

/** How the PR gets merged: by the branch's merge queue, or with a method the rules allow. */
type Route =
  | { readonly kind: "Queue"; readonly ignoredMethod: MergeMethod | undefined }
  | { readonly kind: "Method"; readonly method: MergeMethod }

interface Plan {
  readonly repo: string
  readonly number: number
  readonly pr: WritablePull
  readonly policy: MergePolicy
  /** Wait for the required checks and reviews instead of merging now. */
  readonly isAuto: boolean
  readonly route: Route
}

const VERBS: Readonly<Record<MergeMethod, string>> = { merge: "Merge", squash: "Squash-merge", rebase: "Rebase-merge" }

const WAIT = "once the required checks and reviews pass"

const queuePreview = (plan: Plan, at: string, ignoredMethod: MergeMethod | undefined): ReadonlyArray<string | undefined> => [
  plan.isAuto
    ? `Enable auto-merge on ${at}: it joins the merge queue for ${plan.pr.baseRef} ${WAIT}`
    : `Add ${at} to the merge queue for ${plan.pr.baseRef}`,
  ignoredMethod === undefined ? undefined : `${ignoredMethod} is not used: the queue merges with its own method`
]

const methodPreview = (plan: Plan, at: string, method: MergeMethod): ReadonlyArray<string | undefined> => [
  plan.isAuto
    ? `Enable auto-merge (${method}) on ${at}: GitHub merges it into ${plan.pr.baseRef} ${WAIT}`
    : `${VERBS[method]} ${at} into ${plan.pr.baseRef}`,
  plan.policy.isBranchDeletedOnMerge ? `Then GitHub deletes the branch ${plan.pr.headRef}` : undefined
]

export default defineWrite<Request, Plan>({
  parse: (params) =>
    Result.flatMap(parsePull(params), ({ id }) =>
      params.expectedHeadSha === undefined
        ? Result.fail("expectedHeadSha is required: read the PR with github pr_overview and pass the head SHA it prints, so a PR that moved is not merged unseen.")
        : Result.map(parseHeadSha(params.expectedHeadSha), (expectedHeadSha) => ({ id, expectedHeadSha, method: params.method, isAuto: params.auto ?? false }))),
  plan: Effect.fn("github.merge_pr.plan")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* readPull(call.action, call.repo, number)
    if (pr.state !== "open") {
      return yield* new InvalidRequest({ action: call.action, reason: `${repo}#${number} is ${pr.state}, not open, so it cannot be merged: ${pr.url}. Nothing was changed.` })
    }
    if (pr.isDraft) {
      return yield* new InvalidRequest({
        action: call.action,
        reason: `${repo}#${number} is a draft, so it cannot be merged: mark it ready with github_write update_pr with ready: true, then merge. Nothing was changed.`
      })
    }
    yield* requireHead(call.action, call.repo, pr, request.expectedHeadSha)
    const policy = yield* fetchMergePolicy(call.action, call.repo, number, pr.baseRef)
    if (policy === undefined) return yield* new UnexpectedResponse({ operation: call.action, reason: `GraphQL found no repository ${repo} after REST read its PR #${number}` })
    if (request.isAuto && !policy.isAutoMergeAllowed) {
      return yield* new InvalidRequest({
        action: call.action,
        reason: `auto-merge is turned off in ${repo}'s settings, so ${repo}#${number} cannot wait for its checks: merge it once they pass, or ask an admin to allow auto-merge. Nothing was changed.`
      })
    }
    const shared = { repo, number, pr, policy, isAuto: request.isAuto }
    if (policy.isQueue) return toConfirm<Plan>({ ...shared, route: { kind: "Queue", ignoredMethod: request.method } })
    const method = yield* methodOf(request, policy, pr, repo, call.action)
    return toConfirm<Plan>({ ...shared, route: { kind: "Method", method } })
  }),
  preview: (plan) => {
    const at = `${plan.repo}#${plan.number} at ${plan.pr.headSha.slice(0, 7)}`
    return previewOf(plan.route.kind === "Queue" ? queuePreview(plan, at, plan.route.ignoredMethod) : methodPreview(plan, at, plan.route.method), [])
  },
  apply: Effect.fn("github.merge_pr")(function*(plan, call) {
    const { repo, number, pr, policy, route } = plan
    const shared = { repo, number, url: pr.url, headSha: pr.headSha }
    if (route.kind === "Queue") {
      const ignored = route.ignoredMethod === undefined ? "" : `; ${route.ignoredMethod} was not used`
      if (plan.isAuto) {
        yield* graphql(call.action, AUTO_MERGE_QUEUED, { id: pr.nodeId, oid: pr.headSha }, Schema.Unknown, "write")
        return reply(
          `Enabled auto-merge on ${repo}#${number} at ${pr.headSha.slice(0, 7)}: ${pr.url}\nIt joins the merge queue for ${pr.baseRef} when the required checks and reviews pass; the queue merges with its own method${ignored}.`,
          { ...shared, method: null, isAuto: true, isQueued: false, isMerged: false }
        )
      }
      const queued = yield* graphql(call.action, ENQUEUE, { id: pr.nodeId, oid: pr.headSha }, Enqueued, "write")
      const position = queued.data.enqueuePullRequest?.mergeQueueEntry?.position
      return reply(
        `Added ${repo}#${number} to the merge queue for ${pr.baseRef} at ${pr.headSha.slice(0, 7)}${position === undefined ? "" : `, position ${position}`}: ${pr.url}\nThe queue tests and merges it; the queue merges with its own method${ignored}. Nothing is merged yet.`,
        { ...shared, method: null, isAuto: false, isQueued: true, isMerged: false }
      )
    }
    const { method } = route
    if (plan.isAuto) {
      yield* graphql(call.action, AUTO_MERGE, { id: pr.nodeId, method: graphqlMethod(method), oid: pr.headSha }, Schema.Unknown, "write")
      return reply(
        `Enabled auto-merge (${method}) on ${repo}#${number} at ${pr.headSha.slice(0, 7)}: ${pr.url}\nGitHub merges it when the required checks and reviews pass; nothing is merged yet.${afterMerge(policy, pr)}`,
        { ...shared, method, isAuto: true, isMerged: false }
      )
    }
    const merged = yield* restSend(call.action, "PUT", `/repos/${repo}/pulls/${number}/merge`, [["sha", pr.headSha], ["merge_method", method]], Merged)
    return reply(`Merged ${repo}#${number} (${method}) at ${pr.headSha.slice(0, 7)}: ${pr.url}\nMerge commit ${merged.sha}.${afterMerge(policy, pr)}`, {
      ...shared,
      method,
      mergeSha: merged.sha,
      isAuto: false,
      isMerged: merged.merged
    })
  })
})
