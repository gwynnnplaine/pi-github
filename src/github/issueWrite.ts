/**
 * The GitHub calls the conversation and issue writes share: comments on
 * issues, PRs and discussions, review-thread replies, and issue changes.
 * Every function is one request, so a failure says whether it happened.
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { AnyActionName } from "../spec.ts"
import { type Field, graphql, restSend, restSendIgnoring } from "./gh.ts"
import type { Repo } from "./repo.ts"
import { NoSuchThread } from "./thread.ts"

const repoPath = (repo: Repo): string => `/repos/${repo.owner}/${repo.name}`

const Posted = Schema.Struct({ html_url: Schema.String })

const Created = Schema.Struct({ number: Schema.Int, html_url: Schema.String })

/** Comments on an issue or a PR; answers the comment's URL. */
export const commentOnIssue = (action: AnyActionName, repo: Repo, number: number, body: string) =>
  Effect.map(restSend(action, "POST", `${repoPath(repo)}/issues/${number}/comments`, [["body", body]], Posted), (posted) => posted.html_url)

const DiscussionId = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({ discussion: Schema.NullOr(Schema.Struct({ id: Schema.String })) }))
  })
})

const DiscussionComment = Schema.Struct({
  data: Schema.Struct({ addDiscussionComment: Schema.Struct({ comment: Schema.NullOr(Schema.Struct({ url: Schema.String })) }) })
})

/** Comments on a discussion; answers the comment's URL, or `undefined` if GitHub returned none. */
export const commentOnDiscussion = Effect.fn("github.comment_on_discussion")(function*(action: AnyActionName, repo: Repo, number: number, body: string) {
  const found = yield* graphql(
    action,
    "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { discussion(number: $number) { id } } }",
    { owner: repo.owner, name: repo.name, number },
    DiscussionId
  )
  const discussion = found.data.repository?.discussion
  if (discussion === null || discussion === undefined) return yield* new NoSuchThread({ repo: `${repo.owner}/${repo.name}`, number })
  const posted = yield* graphql(
    action,
    "mutation($discussionId: ID!, $body: String!) { addDiscussionComment(input: { discussionId: $discussionId, body: $body }) { comment { url } } }",
    { discussionId: discussion.id, body },
    DiscussionComment,
    "write"
  )
  return posted.data.addDiscussionComment.comment?.url
})

const ThreadReply = Schema.Struct({
  data: Schema.Struct({
    addPullRequestReviewThreadReply: Schema.NullOr(Schema.Struct({ comment: Schema.NullOr(Schema.Struct({ url: Schema.String })) }))
  })
})

/** Replies on a review thread; answers the reply's URL, or `undefined` if GitHub returned none. */
export const replyOnThread = (action: AnyActionName, threadId: string, body: string) =>
  Effect.map(
    graphql(
      action,
      "mutation($threadId: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) { comment { url } } }",
      { threadId, body },
      ThreadReply,
      "write"
    ),
    (answer) => answer.data.addPullRequestReviewThreadReply?.comment?.url
  )

const ThreadState = Schema.Struct({ data: Schema.Unknown })

/** Resolves (`true`) or reopens (`false`) a review thread. */
export const setThreadResolved = (action: AnyActionName, threadId: string, isResolved: boolean) =>
  Effect.asVoid(
    graphql(
      action,
      isResolved
        ? "mutation($threadId: ID!) { resolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } } }"
        : "mutation($threadId: ID!) { unresolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } } }",
      { threadId },
      ThreadState,
      "write"
    )
  )

/** Opens an issue in one request; answers its number and URL. */
export const openIssue = (action: AnyActionName, repo: Repo, fields: ReadonlyArray<Field>) =>
  restSend(action, "POST", `${repoPath(repo)}/issues`, fields, Created)

/** PATCHes an issue's title, body or state; answers its URL. */
export const patchIssue = (action: AnyActionName, repo: Repo, number: number, fields: ReadonlyArray<Field>) =>
  Effect.map(restSend(action, "PATCH", `${repoPath(repo)}/issues/${number}`, fields, Posted), (patched) => patched.html_url)

/** Adds labels to an issue. */
export const addIssueLabels = (action: AnyActionName, repo: Repo, number: number, labels: ReadonlyArray<string>) =>
  restSendIgnoring(action, "POST", `${repoPath(repo)}/issues/${number}/labels`, labels.map((label): Field => ["labels[]", label]))

/** Removes one label; fails as GhFailed with `isNotFound` when the issue does not carry it. */
export const removeIssueLabel = (action: AnyActionName, repo: Repo, number: number, label: string) =>
  restSendIgnoring(action, "DELETE", `${repoPath(repo)}/issues/${number}/labels/${encodeURIComponent(label)}`, [])

/** Assigns logins to an issue. */
export const addIssueAssignees = (action: AnyActionName, repo: Repo, number: number, assignees: ReadonlyArray<string>) =>
  restSendIgnoring(action, "POST", `${repoPath(repo)}/issues/${number}/assignees`, assignees.map((login): Field => ["assignees[]", login]))
