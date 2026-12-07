/** Issue and pull request search, through GraphQL: real cursors, a real total, and no PRs mixed into issues. */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { graphql } from "./gh.ts"

export interface Listed {
  readonly number: number
  readonly title: string
  readonly state: string
  readonly updatedAt: string
  readonly author: string | undefined
  readonly comments: number
  readonly labels: ReadonlyArray<string>
  readonly isDraft: boolean
  readonly review: string | undefined
}

/** The fields both node kinds share; `isDraft` and `reviewDecision` only exist on pull requests. */
const NODE_FIELDS = "number title state updatedAt author { login } comments { totalCount } labels(first: 10) { nodes { name } }"

const SEARCH_QUERY = `query($q: String!, $n: Int!, $after: String) {
  search(query: $q, type: ISSUE, first: $n, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on Issue { ${NODE_FIELDS} }
      ... on PullRequest { ${NODE_FIELDS} isDraft reviewDecision }
    }
  }
}`

const Node = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  comments: Schema.Struct({ totalCount: Schema.Int }),
  labels: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ name: Schema.String })) }),
  isDraft: Schema.optional(Schema.Boolean),
  reviewDecision: Schema.optional(Schema.NullOr(Schema.String))
})

export const SearchAnswer = Schema.Struct({
  data: Schema.Struct({
    search: Schema.Struct({
      issueCount: Schema.Int,
      pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
      nodes: Schema.Array(Node)
    })
  })
})

export interface SearchPage {
  readonly total: number
  readonly items: ReadonlyArray<Listed>
  /** GitHub's cursor after the last item; `undefined` when GitHub has no next page. */
  readonly next: string | undefined
}

export const searchPageOf = ({ data: { search } }: typeof SearchAnswer.Type): SearchPage => ({
  total: search.issueCount,
  next: search.pageInfo.hasNextPage ? search.pageInfo.endCursor ?? undefined : undefined,
  items: search.nodes.map((node) => ({
    number: node.number,
    title: node.title,
    state: node.state.toLowerCase(),
    updatedAt: node.updatedAt,
    author: node.author?.login,
    comments: node.comments.totalCount,
    labels: node.labels.nodes.map((label) => label.name),
    isDraft: node.isDraft ?? false,
    review: node.reviewDecision ?? undefined
  }))
})

/** `size` results of the search `q` after GitHub's cursor `after`. */
export const searchIssues = (operation: string, q: string, size: number, after: string | undefined) =>
  graphql(operation, SEARCH_QUERY, { q, n: size, after }, SearchAnswer).pipe(Effect.map(searchPageOf))
