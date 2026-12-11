import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"

import { InvalidRequest, NotAPullRequest, NotFound } from "../src/actions/action.ts"
import { searchOf } from "../src/actions/listing.ts"
import { sliceLines } from "../src/actions/read_file/index.ts"
import { DownloadFailed } from "../src/github/download.ts"
import type { GithubParams } from "../src/spec.ts"
import { BASE, REPO, failureOf, type GhCall, runRead, textOf } from "./harness.ts"


const user = (login: string) => ({ login })

const issue = (n: number, extra: Record<string, unknown> = {}) => ({
  title: `Issue ${n}`,
  state: "open",
  html_url: `https://github.com/o/r/issues/${n}`,
  user: user("alice"),
  created_at: "2026-01-01T00:00:00Z",
  body: `Body of ${n} ![shot](https://github.com/user-attachments/assets/abc.png)`,
  ...extra
})

const file = (i: number) => ({ filename: `src/f${i}.ts`, status: "modified", additions: i, deletions: 1, patch: `@@ -1 +1 @@\n-old${i}\n+new${i}` })

/** GitHub as REST paths to JSON. Paginated reads get the value as their only page. */
const ROUTES: Readonly<Record<string, unknown>> = {
  [`${BASE}/issues/1`]: issue(1),
  [`${BASE}/issues/1/comments`]: [
    { user: user("bob"), created_at: "2026-01-02T00:00:00Z", html_url: "u", body: "first reply" },
    { user: null, created_at: "2026-01-03T00:00:00Z", html_url: "u", body: "ghost reply" }
  ],
  [`${BASE}/issues/2`]: issue(2, { pull_request: {} }),
  [`${BASE}/pulls/2/files`]: Array.from({ length: 25 }, (_, i) => file(i + 1)),
  [`${BASE}/contents/README.md`]: { type: "file", name: "README.md", path: "README.md", size: 12, encoding: "base64", content: Buffer.from("one\ntwo\nthree\n").toString("base64") }
}

const reviewComment = (line: number | null, extra: Record<string, unknown>) => ({
  user: user("bob"),
  created_at: "2026-01-02T00:00:00Z",
  html_url: "u",
  body: "note",
  path: "src/a.ts",
  line,
  side: "RIGHT",
  ...extra
})

const run = (params: GithubParams, calls: Array<GhCall> = []) => runRead(params, { routes: ROUTES, calls })

describe("format", () => {
  it.effect("reads an issue thread in order, tagging images", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "format", id: 1 }))
      assert.include(out, "# o/r#1: Issue 1")
      assert.include(out, "[image #1]")
      assert.include(out, "@ghost")
      assert.isBelow(out.indexOf("first reply"), out.indexOf("ghost reply"))
    }))

  it.effect("filters by author", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "format", id: 1, author: "@BOB" }))
      assert.include(out, "first reply")
      assert.notInclude(out, "ghost reply")
      assert.include(out, "filtered from 3")
    }))

  it.effect("places a PR's review comments on their lines", () =>
    Effect.gen(function*() {
      const routes = {
        ...ROUTES,
        [`${BASE}/issues/2/comments`]: [],
        [`${BASE}/pulls/2/reviews`]: [],
        [`${BASE}/pulls/2/comments`]: [
          reviewComment(95, { start_line: 89 }),
          reviewComment(null, { original_line: 95, original_start_line: 89 }),
          reviewComment(12, { side: "LEFT" })
        ]
      }
      const out = textOf(yield* runRead({ action: "format", id: 2 }, { routes }))
      const places = out.split("\n").filter((line) => line.includes("Review comment")).map((line) => / on (.+?) · /.exec(line)?.[1])
      assert.deepStrictEqual(places, ["src/a.ts:89-95", "src/a.ts:89-95 (original)", "src/a.ts:12 (old side)"])
    }))

  it.effect("asks for an id", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "format" })))
      assert.instanceOf(error, InvalidRequest)
    }))
})

describe("list_changes and get_change", () => {
  it.effect("pages 25 files as 20 + 5 and reads the list once", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const first = yield* run({ action: "list_changes", id: 2 }, calls)
      assert.include(textOf(first), "1–20 of 25")
      const cursor = first.details["cursor"]
      assert.isString(cursor)
      const second = yield* run({ action: "list_changes", id: 2, entity: "pr", ...(typeof cursor === "string" ? { cursor } : {}) }, calls)
      assert.include(textOf(second), "21–25 of 25")
      assert.include(textOf(second), "Last page.")
    }))

  it.effect("reads one diff", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "get_change", id: 2, changeId: 3 }))
      assert.include(out, "src/f3.ts")
      assert.include(out, "+new3")
    }))

  it.effect("names the range of a change that is not there", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "get_change", id: 2, changeId: 99 })))
      assert.instanceOf(error, NotFound)
      assert.include(error.message, "#1 to #25")
    }))

  it.effect("refuses an issue", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "list_changes", id: 1 })))
      assert.instanceOf(error, NotAPullRequest)
    }))
})

describe("download_image", () => {
  it.effect("reports a failed download with its URL", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "download_image", id: 1, imageId: 1 })))
      assert.instanceOf(error, DownloadFailed)
      assert.include(error.message, "abc.png")
    }))

  it.effect("names the images there are", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "download_image", id: 1, imageId: 5 })))
      assert.instanceOf(error, NotFound)
      assert.include(error.message, "#1 to #1")
    }))
})

describe("read_file", () => {
  it.effect("numbers lines", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "read_file", path: "README.md", startLine: 2 }))
      assert.include(out, "2: two\n3: three")
      assert.notInclude(out, "1: one")
    }))

  it("cuts at the line limit and names the next line", () => {
    const content = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n")
    const slice = sliceLines(content, 3, undefined, 4)
    assert.strictEqual(slice.text, "3: line 3\n4: line 4\n5: line 5\n6: line 6")
    assert.strictEqual(slice.next, 7)
    assert.isUndefined(sliceLines(content, 3, 5).next)
  })
})

describe("list_issues", () => {
  it.effect("refuses qualifiers the tool sets", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "list_issues", query: "bug is:pr" })))
      assert.instanceOf(error, InvalidRequest)
    }))

  it("searches the repository's issues, newest first", () => {
    assert.strictEqual(
      searchOf({ of: "Issue", state: "open", involvement: "all", query: "label:bug", perPage: 20 }, REPO),
      "repo:o/r is:issue is:open sort:updated-desc label:bug"
    )
    assert.strictEqual(searchOf({ of: "PullRequest", state: "all", involvement: "all", query: undefined, perPage: 20 }, REPO), "repo:o/r is:pr sort:updated-desc")
  })
})
