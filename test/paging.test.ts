import { assert, describe, it } from "@effect/vitest"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { decodeCursor, encodeCursor, type Position, positionOf, renderPage, START } from "../src/paging.ts"
import { globToRegExp } from "../src/glob.ts"

const linesOf = (text: string) => text.split("\n").filter((line) => line.startsWith("- item "))

/** Walks an offset list page by page, as a model following "Next page" would, and returns every item shown. */
const walk = (items: ReadonlyArray<string>, perPage: number, maxBytes?: number) => {
  const seen: Array<string> = []
  let position: Position = START
  for (let guard = 0; guard < items.length + 2; guard++) {
    const page = renderPage({
      key: "k",
      perPage,
      position,
      source: { kind: "Offset" },
      total: items.length,
      items: items.slice(position.shown, position.shown + perPage),
      header: (range) => [range],
      line: (item) => `- item ${item}`,
      empty: "none",
      ...(maxBytes === undefined ? {} : { maxBytes })
    })
    seen.push(...linesOf(page.text).map((line) => line.slice("- item ".length)))
    if (page.cursor === undefined) return seen
    position = Result.getOrThrow(positionOf(page.cursor, "k"))
  }
  throw new Error("paging did not end")
}

describe("renderPage", () => {
  it.prop("shows every item once, in order", [Schema.Array(Schema.String), Schema.Int], ([raw, k]) => {
    const items = raw.map((s, i) => `${i}:${s.replaceAll("\n", " ")}`)
    assert.deepStrictEqual(walk(items, 1 + (Math.abs(k) % 30)), items)
  })

  it.prop("shows every item once under a byte cut", [Schema.Array(Schema.String), Schema.Int], ([raw, k]) => {
    const items = raw.map((s, i) => `${i}:${s.replaceAll("\n", " ").slice(0, 200)}`)
    assert.deepStrictEqual(walk(items, 1 + (Math.abs(k) % 30), 600), items)
  })

  it("says how to continue, and when the list ended", () => {
    const page = renderPage({
      key: "k",
      perPage: 2,
      position: START,
      source: { kind: "Offset" },
      total: 3,
      items: ["a", "b"],
      header: (range) => [`# ${range}`],
      line: (item) => `- ${item}`,
      empty: "none"
    })
    assert.include(page.text, "1–2 of 3")
    assert.include(page.text, `Next page: cursor "${page.cursor}"`)
    const rest = renderPage({
      key: "k",
      perPage: 2,
      position: Result.getOrThrow(positionOf(page.cursor, "k")),
      source: { kind: "Offset" },
      total: 3,
      items: ["c"],
      header: (range) => [`# ${range}`],
      line: (item) => `- ${item}`,
      empty: "none"
    })
    assert.include(rest.text, "Last page.")
    assert.isUndefined(rest.cursor)
  })
})

describe("cursor", () => {
  it.prop("round-trips", [Schema.Int, Schema.Int, Schema.String], ([skip, shown, key]) => {
    const cursor = { key, after: undefined, skip: Math.abs(skip), shown: Math.abs(shown) }
    assert.deepStrictEqual(Result.getOrThrow(decodeCursor(encodeCursor(cursor))), cursor)
  })

  it("is refused for another list", () => {
    const cursor = encodeCursor({ key: "list_issues a/b", after: undefined, skip: 0, shown: 20 })
    assert.isTrue(Result.isFailure(positionOf(cursor, "list_issues a/c")))
    assert.isTrue(Result.isFailure(positionOf("garbage!", "x")))
  })
})

describe("globToRegExp", () => {
  const cases: ReadonlyArray<readonly [string, string, boolean]> = [
    ["src/**/*.ts", "src/a/b/c.ts", true],
    ["src/**/*.ts", "src/c.ts", true],
    ["src/**/*.ts", "lib/c.ts", false],
    ["*.md", "README.md", true],
    ["*.md", "docs/a.md", false],
    ["**/*.{ts,tsx}", "a/b.tsx", true],
    ["**/*.{ts,tsx}", "a/b.js", false],
    ["a?.json", "ab.json", true],
    ["a.json", "aXjson", false]
  ]
  for (const [glob, path, expected] of cases) {
    it(`${glob} ${expected ? "matches" : "does not match"} ${path}`, () => {
      assert.strictEqual(globToRegExp(glob).test(path), expected)
    })
  }
})
