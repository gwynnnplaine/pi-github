/** review_pr: submits a review (approve, request changes or comment) with optional line comments. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { parsePull, pullNumberOf, reply } from "../../actions/action.ts"
import { type Field, restSend } from "../../github/gh.ts"
import { parseHeadSha, readPull, requireHead } from "../../github/pullWrite.ts"
import { slug } from "../../github/repo.ts"
import { defineWrite, previewOf, pullTarget, type Text } from "../write.ts"

type Verdict = "approve" | "request_changes" | "comment"

interface LineComment {
  readonly path: string
  readonly line: number
  readonly startLine: number | undefined
  readonly side: "new" | "old"
  readonly body: string
}

interface Request {
  readonly id: number | undefined
  readonly verdict: Verdict
  readonly body: string | undefined
  readonly comments: ReadonlyArray<LineComment>
  /** Required for approve; checked whenever given. */
  readonly expectedHeadSha: string | undefined
}

const EVENTS: Readonly<Record<Verdict, "APPROVE" | "REQUEST_CHANGES" | "COMMENT">> = {
  approve: "APPROVE",
  request_changes: "REQUEST_CHANGES",
  comment: "COMMENT"
}

const VERDICTS: Readonly<Record<Verdict, string>> = {
  approve: "Approve",
  request_changes: "Request changes on",
  comment: "Comment on"
}

const lineOf = (comment: LineComment): string =>
  `${comment.path}:${comment.startLine === undefined ? "" : `${comment.startLine} to `}${comment.line}${comment.side === "old" ? " (old side)" : ""}`

const Review = Schema.Struct({ id: Schema.Int, html_url: Schema.String })

const commentFields = (comment: LineComment): ReadonlyArray<Field> => {
  const sideName = comment.side === "old" ? "LEFT" : "RIGHT"
  return [
    ["comments[][path]", comment.path],
    ["comments[][line]", comment.line],
    ["comments[][side]", sideName],
    ...(comment.startLine === undefined
      ? []
      : [["comments[][start_line]", comment.startLine] satisfies Field, ["comments[][start_side]", sideName] satisfies Field]),
    ["comments[][body]", comment.body]
  ]
}

export default defineWrite<Request>({
  parse: (params) =>
    Result.flatMap(parsePull(params), ({ id }): Result.Result<Request, string> => {
      const { verdict } = params
      if (verdict === undefined) return Result.fail("verdict is required: approve, request_changes or comment.")
      const comments = (params.comments ?? []).map((c): LineComment => ({
        path: c.path,
        line: c.line,
        startLine: c.startLine,
        side: c.side ?? "new",
        body: c.body
      }))
      const body = params.body === undefined || params.body.trim() === "" ? undefined : params.body
      if (verdict === "approve" && params.expectedHeadSha === undefined) {
        return Result.fail("expectedHeadSha is required to approve: read the PR with github pr_overview and pass the head SHA it prints, so a PR that moved is not approved unseen.")
      }
      if (verdict !== "approve" && body === undefined && comments.length === 0) {
        return Result.fail(`${verdict} needs body or comments: say what the review is about.`)
      }
      const bad = comments.find((c) => c.startLine !== undefined && c.startLine >= c.line)
      if (bad !== undefined) {
        return Result.fail(`comment on ${bad.path}: startLine ${bad.startLine} must be below line ${bad.line}; a multi-line comment runs from startLine to line.`)
      }
      if (params.expectedHeadSha === undefined) return Result.succeed({ id, verdict, body, comments, expectedHeadSha: undefined })
      return Result.map(parseHeadSha(params.expectedHeadSha), (expectedHeadSha) => ({ id, verdict, body, comments, expectedHeadSha }))
    }),
  preview: (request, call) =>
    previewOf([
      `${VERDICTS[request.verdict]} ${pullTarget(call, request.id)}${request.expectedHeadSha === undefined ? "" : ` at ${request.expectedHeadSha.slice(0, 7)}`}`
    ], [
      ["Review", request.body],
      ...request.comments.map((comment): Text => [`On ${lineOf(comment)}`, comment.body])
    ]),
  run: Effect.fn("github.review_pr")(function*(request, call) {
    const repo = slug(call.repo)
    const number = yield* pullNumberOf(call, request.id)
    const pr = yield* readPull(call.action, call.repo, number)
    if (request.expectedHeadSha !== undefined) yield* requireHead(call.action, call.repo, pr, request.expectedHeadSha)
    const review = yield* restSend(call.action, "POST", `/repos/${repo}/pulls/${number}/reviews`, [
      ["commit_id", pr.headSha],
      ["event", EVENTS[request.verdict]],
      ...(request.body === undefined ? [] : [["body", request.body] satisfies Field]),
      ...request.comments.flatMap(commentFields)
    ], Review)
    return reply(
      `Submitted ${request.verdict} review on ${repo}#${number} at ${pr.headSha.slice(0, 7)} with ${request.comments.length} line comment${request.comments.length === 1 ? "" : "s"}: ${review.html_url}`,
      { repo, number, url: pr.url, reviewUrl: review.html_url, reviewId: review.id, verdict: request.verdict, headSha: pr.headSha, comments: request.comments.length }
    )
  })
})
