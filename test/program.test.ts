import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import { parseRequest } from "../src/core.ts"
import { Gh, GhFailed, Github, NoRepo, UnexpectedResponse } from "../src/program.ts"

const SEARCH = JSON.stringify({
  data: { search: { issueCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } }
})

type Answer = (args: ReadonlyArray<string>) => Effect.Effect<string, GhFailed>

/** A Gh that records each argv and answers with `answer`. */
const fakeGh = (calls: Ref.Ref<ReadonlyArray<ReadonlyArray<string>>>, answer: Answer) =>
  Gh.of({
    run: (_operation, args) => Effect.andThen(Ref.update(calls, (all) => [...all, args]), answer(args))
  })

const byCommand: Answer = (args) =>
  Effect.succeed(args[0] === "repo" ? `{"owner":{"login":"o"},"name":"r"}` : SEARCH)

const failing: Answer = (args) =>
  args[0] === "repo"
    ? byCommand(args)
    : Effect.fail(new GhFailed({ operation: "list_issues", code: 1, stderr: "gh: API rate limit exceeded", isKilled: false }))

const noRemote: Answer = () =>
  Effect.fail(new GhFailed({ operation: "repo", code: 1, stderr: "no git remotes found", isKilled: false }))

const empty: Answer = (args) => (args[0] === "repo" ? byCommand(args) : Effect.succeed(""))

const listIssues = Result.getOrThrow(parseRequest({ action: "list_issues" }))

describe("Github", () => {
  it.effect("reads the working directory's repository once, then searches it", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
      const github = yield* Github.make(fakeGh(calls, byCommand))
      yield* github.run(listIssues, "/w")
      const reply = yield* github.run(listIssues, "/w")
      const all = yield* Ref.get(calls)
      assert.strictEqual(all.filter((args) => args[0] === "repo").length, 1)
      assert.isTrue(all[1]?.includes("q=repo:o/r is:issue is:open sort:updated-desc"))
      assert.deepInclude(reply.details, { repo: "o/r", total: 1 })
    }))

  it.effect("reports gh's own error and a way forward, not a JSON parse error", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
      const github = yield* Github.make(fakeGh(calls, failing))
      const error = yield* Effect.flip(github.run(listIssues, "/w"))
      assert.instanceOf(error, GhFailed)
      assert.include(error.message, "API rate limit exceeded")
      assert.include(error.message, "retry after it resets")
      assert.notInclude(error.message, "JSON")
    }))

  it.effect("names the directory when it has no GitHub remote", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
      const github = yield* Github.make(fakeGh(calls, noRemote))
      const error = yield* Effect.flip(github.run(listIssues, "/tmp/x"))
      assert.instanceOf(error, NoRepo)
      assert.include(error.message, "/tmp/x")
      assert.include(error.message, "Pass owner and repo")
    }))

  it.effect("fails as an unexpected response, with the operation, on output that does not decode", () =>
    Effect.gen(function*() {
      const calls = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
      const github = yield* Github.make(fakeGh(calls, empty))
      const error = yield* Effect.flip(github.run(listIssues, "/w"))
      assert.instanceOf(error, UnexpectedResponse)
      assert.include(error.message, "github list_issues")
    }))
})
