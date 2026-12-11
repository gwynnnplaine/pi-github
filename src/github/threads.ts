/** A PR's review threads, read through GraphQL: the unit `github_write reply_thread` answers. */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { graphql } from "./gh.ts"
import type { DiffPlace } from "./place.ts"
import type { Repo } from "./repo.ts"

/** Thread pages read at most; 100 threads each, so 5,000 threads. */
const MAX_PAGES = 50

const ThreadsJson = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(Schema.Struct({
      pullRequest: Schema.NullOr(Schema.Struct({
        reviewThreads: Schema.Struct({
          pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
          nodes: Schema.Array(Schema.Struct({
            id: Schema.String,
            path: Schema.String,
            line: Schema.NullOr(Schema.Int),
            startLine: Schema.NullOr(Schema.Int),
            originalLine: Schema.NullOr(Schema.Int),
            originalStartLine: Schema.NullOr(Schema.Int),
            diffSide: Schema.NullOr(Schema.Literals(["LEFT", "RIGHT"])),
            isResolved: Schema.Boolean,
            isOutdated: Schema.Boolean,
            comments: Schema.Struct({
              totalCount: Schema.Int,
              nodes: Schema.Array(Schema.Struct({
                author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
                body: Schema.String,
                createdAt: Schema.String,
                url: Schema.String
              }))
            })
          }))
        })
      }))
    }))
  })
})

const THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id path line startLine originalLine originalStartLine diffSide isResolved isOutdated
          comments(first: 100) { totalCount nodes { author { login } body createdAt url } }
        }
      }
    }
  }
}`

export interface ThreadComment {
  /** `undefined`: a deleted account ("ghost"). */
  readonly author: string | undefined
  readonly body: string
  readonly createdAt: string
  readonly url: string
}

export interface ReviewThread extends DiffPlace {
  /** The GraphQL node id `github_write reply_thread` takes as `threadId`. */
  readonly id: string
  readonly isResolved: boolean
  readonly isOutdated: boolean
  /** The first 100, oldest first. */
  readonly comments: ReadonlyArray<ThreadComment>
  /** All comments on the thread; above `comments.length` when it has more than 100. */
  readonly commentCount: number
}

/** Every review thread of a PR, in GitHub's order (by file, then position); empty when the PR is not there. */
export const fetchReviewThreads = Effect.fn("github.review_threads")(function*(operation: string, repo: Repo, number: number) {
  const threads: Array<ReviewThread> = []
  let after: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = yield* graphql(operation, THREADS_QUERY, { owner: repo.owner, repo: repo.name, number, after }, ThreadsJson)
    const connection = answer.data.repository?.pullRequest?.reviewThreads
    if (connection === undefined) break
    threads.push(...connection.nodes.map((t): ReviewThread => ({
      id: t.id,
      path: t.path,
      line: t.line ?? undefined,
      startLine: t.startLine ?? undefined,
      originalLine: t.originalLine ?? undefined,
      originalStartLine: t.originalStartLine ?? undefined,
      side: t.diffSide ?? undefined,
      isResolved: t.isResolved,
      isOutdated: t.isOutdated,
      comments: t.comments.nodes.map((c) => ({ author: c.author?.login, body: c.body.trim(), createdAt: c.createdAt, url: c.url })),
      commentCount: t.comments.totalCount
    })))
    if (!connection.pageInfo.hasNextPage || connection.pageInfo.endCursor === null) break
    after = connection.pageInfo.endCursor
  }
  return threads
})
