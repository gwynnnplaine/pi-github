import { assert, describe, it } from "@effect/vitest"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  decodeCursor,
  encodeCursor,
  fetchSize,
  type Item,
  type ListRequest,
  parseRequest,
  type Position,
  positionOf,
  renderList,
  type Repo,
  SEARCH_LIMIT,
  searchOf,
  type SearchPage,
  searchPageOf
} from "../src/core.ts"

const repo: Repo = { owner: "o", name: "r" }

const request = (overrides: Partial<ListRequest> = {}): ListRequest => ({
  kind: "List",
  of: "Issue",
  repo: undefined,
  state: "open",
  query: undefined,
  perPage: 20,
  cursor: undefined,
  ...overrides
})

const item = (n: number, title = `issue ${n}`): Item => ({
  number: n,
  title,
  state: "open",
  updatedAt: "2026-12-07T10:00:00Z",
  author: "octocat",
  comments: 0,
  labels: [],
  isDraft: false,
  review: undefined
})

/** A fake GitHub search over items 1..total: its cursor is the index after the page, and it stops at SEARCH_LIMIT. */
const github = (total: number, title: (n: number) => string = (n) => `issue ${n}`) =>
  (after: string | undefined, size: number): SearchPage => {
    const start = after === undefined ? 0 : Number(after)
    const end = Math.min(start + size, total, SEARCH_LIMIT)
    const items = Array.from({ length: Math.max(0, end - start) }, (_, i) => item(start + i + 1, title(start + i + 1)))
    return { total, items, next: end < Math.min(total, SEARCH_LIMIT) ? String(end) : undefined }
  }

/** Pages through a search the way the model does, returning the item numbers of each reply. */
const pageThrough = (total: number, perPage: number, maxBytes?: number, title?: (n: number) => string) => {
  const search = github(total, title)
  const pages: Array<ReadonlyArray<number>> = []
  let cursor: string | undefined
  for (let guard = 0; guard < 2000; guard++) {
    const decoded = cursor === undefined ? undefined : Result.getOrThrow(decodeCursor(cursor))
    const req = request({ perPage, cursor: decoded })
    const query = searchOf(req, repo)
    const position = Result.getOrThrow(positionOf(req, query))
    const out = renderList(req, repo, query, position, search(position.after, fetchSize(position, perPage)), maxBytes)
    pages.push([...out.text.matchAll(/^- #(\d+) /gm)].map((m) => Number(m[1])))
    if (out.cursor === undefined) return pages
    cursor = out.cursor
  }
  throw new Error("paging did not end")
}

describe("parseRequest", () => {
  it("maps actions to kinds and fills defaults", () => {
    const out = Result.getOrThrow(parseRequest({ action: "list_prs" }))
    assert.deepStrictEqual(out, { ...request({ of: "PullRequest" }) })
  })

  it("wants owner and repo together", () => {
    assert.isTrue(Result.isFailure(parseRequest({ action: "list_issues", owner: "o" })))
  })

  it("rejects qualifiers the tool sets, and keeps the rest", () => {
    for (const query of ["repo:x/y", "is:pr", "is:open bug", "sort:created", "-is:closed", "org:x"]) {
      assert.isTrue(Result.isFailure(parseRequest({ action: "list_issues", query })), query)
    }
    for (const query of ["label:bug", "is:merged", "author:octocat crash", "review-requested:@me", "repository layout"]) {
      assert.strictEqual(Result.getOrThrow(parseRequest({ action: "list_prs", query })).query, query)
    }
  })

  it("rejects a cursor it did not print", () => {
    const out = parseRequest({ action: "list_issues", cursor: "not-a-cursor" })
    assert.isTrue(Result.isFailure(out) && out.failure.message.includes("previous reply"))
  })
})

describe("searchOf", () => {
  it("scopes, filters by kind and state, and sorts by activity", () => {
    assert.strictEqual(searchOf(request(), repo), "repo:o/r is:issue is:open sort:updated-desc")
    assert.strictEqual(
      searchOf(request({ of: "PullRequest", state: "all", query: "label:bug" }), repo),
      "repo:o/r is:pr sort:updated-desc label:bug"
    )
  })
})

describe("cursor", () => {
  it.prop(
    "decodes to what was encoded",
    [Schema.String, Schema.NullOr(Schema.String), Schema.Int, Schema.Int],
    ([search, after, skip, shown]) => {
      const cursor = { search, after: after ?? undefined, skip: Math.abs(skip), shown: Math.abs(shown) }
      assert.deepStrictEqual(Result.getOrThrow(decodeCursor(encodeCursor(cursor))), cursor)
    }
  )

  it("only continues the search it came from", () => {
    const cursor = { search: "repo:o/r is:issue is:open sort:updated-desc", after: "20", skip: 0, shown: 20 }
    assert.isTrue(Result.isSuccess(positionOf(request({ cursor }), cursor.search)))
    const other = positionOf(request({ cursor }), "repo:o/r is:issue is:closed sort:updated-desc")
    assert.isTrue(Result.isFailure(other) && other.failure.includes("belongs to the search"))
  })
})

describe("paging", () => {
  it.prop(
    "visits every result once, in order, in pages of exactly perPage until the last",
    [Schema.Int, Schema.Int],
    ([t, p]) => {
      const total = Math.abs(t) % 260
      const perPage = 1 + (Math.abs(p) % 100)
      const pages = pageThrough(total, perPage)
      assert.deepStrictEqual(pages.flat(), Array.from({ length: total }, (_, i) => i + 1))
      for (const page of pages.slice(0, -1)) assert.strictEqual(page.length, perPage)
    }
  )

  it.prop(
    "never skips or repeats a result when the byte limit cuts a page",
    [Schema.Int, Schema.Int, Schema.Int],
    ([t, p, b]) => {
      const total = Math.abs(t) % 120
      const perPage = 1 + (Math.abs(p) % 100)
      const maxBytes = 400 + (Math.abs(b) % 4000)
      const pages = pageThrough(total, perPage, maxBytes, (n) => `issue ${n} ${"x".repeat(n % 7 * 30)}`)
      assert.deepStrictEqual(pages.flat(), Array.from({ length: total }, (_, i) => i + 1))
    }
  )

  it("stops at GitHub's 1000-result search limit and says how to reach the rest", () => {
    const pages = pageThrough(2345, 100)
    assert.strictEqual(pages.flat().length, SEARCH_LIMIT)
    const req = request({ perPage: 100 })
    const position: Position = { after: "900", skip: 0, shown: 900 }
    const out = renderList(req, repo, searchOf(req, repo), position, github(2345)("900", 100))
    assert.include(out.text, "stops at the first 1000 of 2345")
    assert.isUndefined(out.cursor)
  })

  it("names the total and the range", () => {
    const req = request({ perPage: 2 })
    const out = renderList(req, repo, searchOf(req, repo), { after: undefined, skip: 0, shown: 0 }, github(5)(undefined, 2))
    assert.include(out.text, "# open issues in o/r: 5")
    assert.include(out.text, "1–2 of 5")
    assert.include(out.text, "Next page: cursor")
  })

  it("says when nothing matches", () => {
    const req = request()
    const out = renderList(req, repo, searchOf(req, repo), { after: undefined, skip: 0, shown: 0 }, github(0)(undefined, 20))
    assert.include(out.text, "No open issues in o/r match")
  })
})

describe("searchPageOf", () => {
  it("decodes GitHub's search answer", () => {
    const stdout = JSON.stringify({
      data: {
        search: {
          issueCount: 279,
          pageInfo: { hasNextPage: true, endCursor: "Y3Vyc29yOjM=" },
          nodes: [{
            number: 1,
            title: "t",
            state: "OPEN",
            updatedAt: "2026-12-07T21:30:42Z",
            author: null,
            comments: { totalCount: 4 },
            labels: { nodes: [{ name: "bug" }] },
            isDraft: true,
            reviewDecision: "APPROVED"
          }]
        }
      }
    })
    const page = Result.getOrThrow(searchPageOf(stdout))
    assert.strictEqual(page.total, 279)
    assert.strictEqual(page.next, "Y3Vyc29yOjM=")
    assert.deepStrictEqual(page.items[0], {
      number: 1,
      title: "t",
      state: "open",
      updatedAt: "2026-12-07T21:30:42Z",
      author: undefined,
      comments: 4,
      labels: ["bug"],
      isDraft: true,
      review: "APPROVED"
    })
  })

  it("fails on output that is not GitHub's answer", () => {
    assert.isTrue(Result.isFailure(searchPageOf("")))
    assert.isTrue(Result.isFailure(searchPageOf(`{"errors":[{"message":"x"}]}`)))
  })
})
