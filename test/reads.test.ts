import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Layer from "effect/Layer"
import { InvalidRequest, NotFound } from "../src/actions/action.ts"
import { clipTail, sharesOf, tailOf } from "../src/github/checkLogs.ts"
import { ACTIONS } from "../src/actions/registry.ts"
import { DownloadFailed, Downloads } from "../src/github/download.ts"
import { Gh, GhFailed } from "../src/github/gh.ts"
import { Reads } from "../src/github/reads.ts"
import { Git, Repos } from "../src/github/repo.ts"
import type { GithubParams } from "../src/spec.ts"
import { BASE, Dynamic, fakeGh, fakeGit, fakeWatches, fieldsOf, failureOf, type GhCall, REPO, type Routes, runRead, textOf } from "./harness.ts"
import { Watches } from "../src/watch/watches.ts"

const SHA = "0123456789abcdef0123456789abcdef01234567"

const pull = (extra: Record<string, unknown> = {}) => ({
  number: 2,
  title: "Add things",
  state: "open",
  user: { login: "alice" },
  html_url: "https://github.com/o/r/pull/2",
  head: { ref: "feature", sha: SHA, repo: { owner: { login: "o" } } },
  base: { ref: "main" },
  additions: 3,
  deletions: 1,
  changed_files: 1,
  ...extra
})

const BRANCH_LOOKUP = "/repos/o/r/pulls?state=open&head=o%3Afeature"

const mergeState = (extra: Record<string, unknown> = {}, threads: ReadonlyArray<boolean> = [], totalCount = threads.length) => ({
  data: {
    repository: {
      pullRequest: {
        mergeable: "MERGEABLE",
        mergeStateStatus: "BLOCKED",
        autoMergeRequest: null,
        reviewThreads: { totalCount, nodes: threads.map((isResolved) => ({ isResolved })) },
        ...extra
      }
    }
  }
})

const base: Routes = {
  [`${BASE}/issues/2`]: { title: "Add things", state: "open", html_url: "https://github.com/o/r/pull/2", user: { login: "alice" }, created_at: "2026-01-01T00:00:00Z", pull_request: {} },
  [`${BASE}/pulls/2`]: pull(),
  [`${BASE}/pulls/2/files`]: [{ filename: "a.ts", status: "modified", additions: 3, deletions: 1 }],
  [`${BASE}/pulls/2/reviews`]: [],
  [`${BASE}/commits/${SHA}/check-runs`]: { check_runs: [] },
  [`${BASE}/commits/${SHA}/status`]: { statuses: [] },
  [`${BASE}/compare/main...o:feature`]: { behind_by: 4 },
  graphql: mergeState({}, [true, false, false])
}

const run = (params: GithubParams, routes: Routes = base, calls: Array<GhCall> = []) => runRead(params, { routes: { ...base, ...routes }, calls })

describe("the PR id is optional", () => {
  it.effect("reads the current branch's open PR", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const out = textOf(yield* run({ action: "list_pr_commits" }, { [BRANCH_LOOKUP]: [{ number: 2 }], [`${BASE}/pulls/2/commits`]: [] }, calls))
      assert.include(out, "o/r#2")
      assert.isTrue(calls.some((c) => c.args.includes(`${BASE}/pulls/2/commits?per_page=100`)))
    }))

  it.effect("names the branch when it has no open PR", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "list_changes" }, { [BRANCH_LOOKUP]: [] })))
      assert.instanceOf(error, NotFound)
      assert.include(error.message, "o:feature")
    }))

  it.effect.each(["pr_overview", "list_changes", "list_pr_commits", "list_review_comments", "list_pr_checks", "get_check_log"] as const)(
    "%s falls back to the branch",
    (action) =>
      Effect.gen(function*() {
        const error = failureOf(yield* Effect.exit(run({ action }, { [BRANCH_LOOKUP]: [] })))
        assert.instanceOf(error, NotFound)
      })
  )
})

describe("pr_overview state", () => {
  it.effect("prints mergeability, distance behind, auto-merge, unresolved threads and the full head SHA", () =>
    Effect.gen(function*() {
      const reply = yield* run({ action: "pr_overview", id: 2 })
      const out = textOf(reply)
      assert.include(out, `feature → main at ${SHA}`)
      assert.include(out, "expectedHeadSha for github_write merge_pr")
      assert.include(out, "mergeable: mergeable (blocked) · behind base: 4")
      assert.include(out, "auto-merge: off · unresolved review threads: 2")
      assert.deepStrictEqual(
        [reply.details?.["expectedHeadSha"], reply.details?.["behindBy"], reply.details?.["unresolvedThreads"], reply.details?.["isAutoMergeOn"]],
        [SHA, 4, 2, false]
      )
    }))

  it.effect("says unknown when the compare read fails, and still answers", () =>
    Effect.gen(function*() {
      const failed = new GhFailed({ operation: "pr_overview", code: 1, stderr: "HTTP 500", isKilled: false })
      const out = textOf(yield* run({ action: "pr_overview", id: 2 }, { [`${BASE}/compare/main...o:feature`]: failed }))
      assert.include(out, "behind base: unknown")
      assert.include(out, "mergeable: mergeable")
    }))

  it.effect("says at least N past 100 threads, and shows auto-merge", () =>
    Effect.gen(function*() {
      const graphql = mergeState({ autoMergeRequest: { enabledAt: "2026-01-01T00:00:00Z", mergeMethod: "SQUASH" } }, [false, false], 130)
      const out = textOf(yield* run({ action: "pr_overview", id: 2 }, { graphql }))
      assert.include(out, "auto-merge: on (squash)")
      assert.include(out, "unresolved review threads: at least 2")
    }))

  it.effect("names the allowed merge methods, the default and the queue, so the agent picks before merging", () =>
    Effect.gen(function*() {
      const settings = {
        data: {
          repository: {
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: false,
            viewerDefaultMergeMethod: "MERGE",
            autoMergeAllowed: false,
            deleteBranchOnMerge: true,
            pullRequest: { isMergeQueueEnabled: false }
          }
        }
      }
      const graphql = new Dynamic((args) => (args.some((a) => a.includes("mergeCommitAllowed")) ? settings : mergeState()))
      const routes = { graphql, [`${BASE}/rules/branches/main`]: [{ type: "required_linear_history" }] }
      const reply = yield* run({ action: "pr_overview", id: 2 }, routes)
      assert.include(
        textOf(reply),
        "- merge with: squash (default) · merge queue: no · auto-merge allowed: no · head branch deleted after merge: yes\n  (repository settings turn off rebase; linear history is required, so no merge commits)"
      )
      assert.deepStrictEqual(
        [reply.details?.["allowedMergeMethods"], reply.details?.["defaultMergeMethod"], reply.details?.["isMergeQueue"]],
        [["squash"], "squash", false]
      )
    }))

  it.effect("says the merge methods are unknown when the settings cannot be read, and still answers", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "pr_overview", id: 2 }))
      assert.include(out, "- merge with: unknown")
      assert.include(out, "mergeable: mergeable")
    }))

  it.effect("compares against the fork's owner", () =>
    Effect.gen(function*() {
      const routes = {
        [`${BASE}/pulls/2`]: pull({ head: { ref: "fix/x", sha: SHA, repo: { owner: { login: "fork" } } } }),
        [`${BASE}/compare/main...fork:fix/x`]: { behind_by: 0 }
      }
      assert.include(textOf(yield* run({ action: "pr_overview", id: 2 }, routes)), "behind base: 0")
    }))
})

interface ThreadSpec {
  readonly id: string
  readonly path: string
  readonly line: number | null
  readonly startLine: number | null
  readonly originalLine: number | null
  readonly originalStartLine: number | null
  readonly diffSide: "LEFT" | "RIGHT"
  readonly isResolved: boolean
  readonly isOutdated: boolean
  readonly comments: ReadonlyArray<{ readonly author: string | null; readonly body: string; readonly createdAt: string }>
}

const thread = (id: string, extra: Partial<ThreadSpec> = {}): ThreadSpec => ({
  id,
  path: "src/a.ts",
  line: 7,
  startLine: null,
  originalLine: 7,
  originalStartLine: null,
  diffSide: "RIGHT",
  isResolved: false,
  isOutdated: false,
  comments: [{ author: "bob", body: `body of ${id}`, createdAt: "2026-02-01T00:00:00Z" }],
  ...extra
})

/** GraphQL answering `threads` two at a time, by the `after` cursor the query sent. */
const threadsRoute = (threads: ReadonlyArray<ThreadSpec>, size = 2) =>
  new Dynamic((args) => {
    const after = fieldsOf(args).find(([name]) => name === "after")?.[1]
    const from = after === undefined ? 0 : Number(after)
    const nodes = threads.slice(from, from + size).map((t) => ({
      ...t,
      comments: { totalCount: t.comments.length, nodes: t.comments.map((c) => ({ ...c, author: c.author === null ? null : { login: c.author }, url: `https://github.com/o/r/pull/2#${t.id}` })) }
    }))
    const hasNextPage = from + size < threads.length
    return { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage, endCursor: hasNextPage ? String(from + size) : null }, nodes } } } } }
  })

const THREADS = [
  thread("T1"),
  thread("T2", { isResolved: true, path: "src/b.ts", comments: [{ author: "carol", body: "fixed", createdAt: "2026-03-01T00:00:00Z" }] }),
  thread("T3", { isOutdated: true, line: null, comments: [{ author: "bob", body: "old", createdAt: "2026-01-01T00:00:00Z" }, { author: null, body: "ghost reply", createdAt: "2026-01-02T00:00:00Z" }] })
]

const list = (extra: Partial<GithubParams> = {}) => Effect.map(run({ action: "list_review_comments", id: 2, ...extra }, { graphql: threadsRoute(THREADS) }), textOf)

describe("list_review_comments", () => {
  it.effect("pages through every thread and prints ids, places and marks", () =>
    Effect.gen(function*() {
      const out = yield* list()
      assert.include(out, "# Review threads in o/r#2: 3")
      assert.include(out, "### src/a.ts:7 · unresolved · threadId T1")
      assert.include(out, "### src/b.ts:7 · resolved · threadId T2")
      assert.include(out, "### src/a.ts:7 (original) · unresolved, outdated · threadId T3")
      assert.include(out, "@ghost")
      assert.include(out, "github_write reply_thread")
    }))

  it.effect("places a thread on its lines: a range, the original lines once outdated, the old side, or the whole file", () =>
    Effect.gen(function*() {
      const places = [
        thread("P1", { startLine: 89, line: 95, originalStartLine: 89, originalLine: 95 }),
        thread("P2", { isOutdated: true, line: null, startLine: null, originalStartLine: 89, originalLine: 95 }),
        thread("P3", { startLine: 12, line: 12, originalLine: 12, diffSide: "LEFT" }),
        thread("P4", { isOutdated: true, line: null, originalLine: 12, diffSide: "LEFT" }),
        thread("P5", { line: null, originalLine: null })
      ]
      const out = textOf(yield* run({ action: "list_review_comments", id: 2 }, { graphql: threadsRoute(places) }))
      const headings = out.split("\n").filter((line) => line.startsWith("### "))
      assert.deepStrictEqual(headings, [
        "### src/a.ts:89-95 · unresolved · threadId P1",
        "### src/a.ts:89-95 (original) · unresolved, outdated · threadId P2",
        "### src/a.ts:12 (old side) · unresolved · threadId P3",
        "### src/a.ts:12 (original, old side) · unresolved, outdated · threadId P4",
        "### src/a.ts · unresolved · threadId P5"
      ])
    }))

  it.effect("keeps only unresolved or resolved threads", () =>
    Effect.gen(function*() {
      const unresolved = yield* list({ threadState: "unresolved" })
      assert.notInclude(unresolved, "T2")
      assert.include(unresolved, "T3")
      const resolved = yield* list({ threadState: "resolved" })
      assert.include(resolved, "threadId T2")
      assert.notInclude(resolved, "threadId T1")
    }))

  it.effect("keeps threads with a comment by the author, whole", () =>
    Effect.gen(function*() {
      const out = yield* list({ author: "@CAROL" })
      assert.include(out, "threadId T2")
      assert.notInclude(out, "threadId T1")
      const bob = yield* list({ author: "bob" })
      assert.include(bob, "ghost reply")
      assert.include(bob, "filtered from 3")
    }))

  it.effect("filters by path and by comment time", () =>
    Effect.gen(function*() {
      const byPath = yield* list({ path: "/src/b.ts" })
      assert.include(byPath, "threadId T2")
      assert.notInclude(byPath, "threadId T1")
      const byTime = yield* list({ since: "2026-02-15", until: "2026-12-31" })
      assert.include(byTime, "threadId T2")
      assert.notInclude(byTime, "threadId T3")
    }))

  it.effect("pages with a cursor bound to the filters", () =>
    Effect.gen(function*() {
      const routes = { graphql: threadsRoute(THREADS) }
      const first = textOf(yield* run({ action: "list_review_comments", id: 2, perPage: 2 }, routes))
      assert.include(first, "threadId T1")
      assert.notInclude(first, "threadId T3")
      const cursor = /cursor "([^"]+)"/.exec(first)?.[1]
      assert.isString(cursor)
      const second = textOf(yield* run({ action: "list_review_comments", id: 2, perPage: 2, ...(cursor === undefined ? {} : { cursor }) }, routes))
      assert.include(second, "threadId T3")
      assert.include(second, "Last page.")
      const other = failureOf(yield* Effect.exit(run({ action: "list_review_comments", id: 2, perPage: 2, threadState: "resolved", ...(cursor === undefined ? {} : { cursor }) }, routes)))
      assert.instanceOf(other, InvalidRequest)
    }))

  it.effect("says when there are none", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "list_review_comments", id: 2 }, { graphql: threadsRoute([]) }))
      assert.include(out, "has no review threads")
    }))
})

const checkRun = (id: number, name: string, conclusion: string | null, app = "github-actions") => ({
  id,
  app: { slug: app },
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  html_url: `https://github.com/o/r/actions/runs/1/job/${id}`,
  started_at: null,
  completed_at: null
})

const RUNS = [checkRun(11, "build", "failure"), checkRun(12, "lint", "success"), checkRun(13, "Vercel", "failure", "vercel"), checkRun(14, "test", "failure")]

const stamped = (lines: ReadonlyArray<string>) => lines.map((l, i) => `2026-04-01T10:00:${String(i % 60).padStart(2, "0")}.1234567Z ${l}`).join("\n")

/** `run` with raw-text routes for job logs: the table fake answers JSON only. */
const runWithLogs = (params: GithubParams, logs: Readonly<Record<number, string | GhFailed>>, runs: ReadonlyArray<unknown> = RUNS, statuses: ReadonlyArray<unknown> = []) => {
  const routes: Routes = { ...base, [`${BASE}/commits/${SHA}/check-runs`]: { check_runs: runs }, [`${BASE}/commits/${SHA}/status`]: { statuses } }
  const json = fakeGh(routes, [])
  const gh = Gh.of({
    run: (operation, args, effect) => {
      const found = /\/actions\/jobs\/(\d+)\/logs$/.exec(args.at(-1) ?? "")
      if (found === null) return json.run(operation, args, effect)
      const log = logs[Number(found[1])]
      if (log === undefined) return Effect.fail(new GhFailed({ operation, code: 1, stderr: "gh: Not Found (HTTP 404)", isKilled: false }))
      if (log instanceof GhFailed) return Effect.fail(log)
      return log.includes("\u001b") && !args.includes("--allow-escape-sequences")
        ? Effect.fail(new GhFailed({ operation, code: 1, stderr: "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway", isKilled: false }))
        : Effect.succeed(log)
    }
  })
  const downloads = Downloads.of({ fetch: (url) => Effect.fail(new DownloadFailed({ url, reason: "offline" })), save: () => Effect.void, token: Effect.succeed(undefined) })
  const layer = Layer.mergeAll(
    Reads.layer.pipe(Layer.provideMerge(Layer.succeed(Gh, gh))),
    Repos.layer.pipe(Layer.provideMerge(Layer.succeed(Git, fakeGit("feature")))),
    Layer.succeed(Downloads, downloads),
    Layer.succeed(Watches, fakeWatches())
  )
  return ACTIONS[params.action]({ action: params.action, params, repo: REPO, cwd: "/work" }).pipe(Effect.provide(layer))
}

/** A commit status (the Statuses API), as GitHub's combined status lists it. */
const commitStatus = (id: number, context: string, state: string, description: string | null = null, target_url: string | null = null) => ({ id, context, state, description, target_url })

/** ClickHouse/ClickHouse#137068's statuses at fd9f2f4: two failing gates that check runs never show. */
const STATUSES = [
  commitStatus(1, "license/cla", "success", "Contributor License Agreement is signed.", "https://cla-assistant.io/o/r?pullRequest=2"),
  commitStatus(2, "CH Inc sync", "pending", "GitHub doesn't know if the PR is mergeable"),
  commitStatus(3, "Mergeable Check", "failure", "Failed: 2", ""),
  commitStatus(4, "PR", "failure", "", "https://reports.example/PR=2")
]

describe("commit statuses", () => {
  const routes: Routes = { [`${BASE}/commits/${SHA}/check-runs`]: { check_runs: RUNS }, [`${BASE}/commits/${SHA}/status`]: { statuses: STATUSES } }

  it.effect("list_pr_checks lists them next to the check runs, marked as commit statuses", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "list_pr_checks", id: 2 }, routes))
      assert.include(out, ": 8 (5 failed, 1 running, 2 passed)")
      assert.include(out, "- failed: Mergeable Check (commit status: failure, Failed: 2)\n")
      assert.include(out, "- failed: PR (commit status: failure) https://reports.example/PR=2")
      assert.include(out, "- running: CH Inc sync (commit status: pending, GitHub doesn't know if the PR is mergeable)")
    }))

  it.effect("pr_overview counts them and names the failing ones", () =>
    Effect.gen(function*() {
      const out = textOf(yield* run({ action: "pr_overview", id: 2 }, routes))
      assert.include(out, "- 5 failed, 1 running, 2 passed")
      assert.include(out, "- failed: Mergeable Check (commit status: failure, Failed: 2)")
    }))

  it.effect("get_check_log says a status has no log here and links to it", () =>
    Effect.gen(function*() {
      const reply = yield* runWithLogs({ action: "get_check_log", id: 2, check: "pr" }, {}, RUNS, STATUSES)
      assert.include(textOf(reply), "## PR (commit status: failure) https://reports.example/PR=2\nNo log from here: it is a commit status, which keeps no log on GitHub. See https://reports.example/PR=2")
      assert.deepStrictEqual(reply.details?.["checks"], [{ kind: "status", id: null, name: "PR", app: null, url: "https://reports.example/PR=2", hasLog: false }])
    }))
})

describe("get_check_log", () => {
  it.effect("reads a log with terminal colours and prints it without escape codes", () =>
    Effect.gen(function*() {
      const out = textOf(yield* runWithLogs({ action: "get_check_log", id: 2, check: "build" }, { 11: stamped(["\u001b[36;1mpnpm test\u001b[0m", "\u001b[31mError:\u001b[0m boom"]) }))
      assert.include(out, "pnpm test\nError: boom")
      assert.notInclude(out, "\u001b")
      assert.notInclude(out, "Log unavailable")
    }))

  it.effect("tails the failing GitHub Actions checks, strips timestamps, and prints the URL for other apps", () =>
    Effect.gen(function*() {
      const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`)
      const reply = yield* runWithLogs({ action: "get_check_log", id: 2, tailLines: 3 }, { 11: stamped(lines), 14: stamped(["only"]) })
      const out = textOf(reply)
      assert.include(out, "line 297\nline 298\nline 299")
      assert.notInclude(out, "line 296")
      assert.notInclude(out, "2026-04-01")
      assert.include(out, "## build (failure)")
      assert.include(out, "## test (failure)")
      assert.notInclude(out, "## lint")
      assert.include(out, "## Vercel (failure) https://github.com/o/r/actions/runs/1/job/13\nNo log from here: it ran in vercel. See https://github.com/o/r/actions/runs/1/job/13")
    }))

  it.effect("reads the named check, ignoring case, even when it passed", () =>
    Effect.gen(function*() {
      const out = textOf(yield* runWithLogs({ action: "get_check_log", id: 2, check: "LINT" }, { 12: stamped(["all good"]) }))
      assert.include(out, "## lint (success)")
      assert.include(out, "all good")
      assert.notInclude(out, "## build")
    }))

  it.effect("lists the check names when the named one is absent", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(runWithLogs({ action: "get_check_log", id: 2, check: "deploy" }, {})))
      assert.instanceOf(error, NotFound)
      assert.include(error.message, "build, test, Vercel")
    }))

  it.effect("says so, with counts, when nothing failed", () =>
    Effect.gen(function*() {
      const out = textOf(yield* runWithLogs({ action: "get_check_log", id: 2 }, {}, [checkRun(12, "lint", "success"), checkRun(15, "slow", null)]))
      assert.include(out, "No check failed")
      assert.include(out, "2 checks (1 running, 1 passed)")
    }))

  it.effect("keeps going when one log is gone", () =>
    Effect.gen(function*() {
      const out = textOf(yield* runWithLogs({ action: "get_check_log", id: 2 }, { 14: stamped(["kept"]) }))
      assert.include(out, "Log unavailable")
      assert.include(out, "kept")
    }))

  it.effect("keeps the reply under 45 KB however long the logs are", () =>
    Effect.gen(function*() {
      const huge = stamped(Array.from({ length: 2000 }, (_, i) => `${"x".repeat(200)} ${i}`))
      const out = textOf(yield* runWithLogs({ action: "get_check_log", id: 2, tailLines: 2000 }, { 11: huge, 14: huge }))
      assert.isAtMost(Buffer.byteLength(out), 45 * 1024)
      assert.include(out, " 1999")
    }))

  const Words = Schema.Array(Schema.String.check(Schema.isPattern(/^[a-z ]{0,20}$/)))
  const Small = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))

  it.prop("tailOf keeps the last count lines, without timestamps", [Words, Small], ([lines, count]) => {
    assert.strictEqual(tailOf(stamped(lines), count), lines.slice(-count).join("\n"))
  })

  it.effect("ends the tail at the last ##[error] line, leaving out the post-job cleanup after it", () =>
    Effect.sync(() => {
      const log = stamped(["setup", "step one", "##[error]budget grew", "##[error]Process completed with exit code 1.", "Post job cleanup.", "git config --unset x", "Cleaning up orphan processes"])
      assert.strictEqual(
        tailOf(log, 3),
        "step one\n##[error]budget grew\n##[error]Process completed with exit code 1.\n[3 lines after the last ##[error], the post-job cleanup, left out]"
      )
    }))

  it.prop("tailOf leaves no escape or control character but tab and newline, whatever the log holds", [Schema.String, Small], ([log, count]) => {
    const out = tailOf(log, count)
    const bad = Array.from({ length: out.length }, (_, i) => out.charCodeAt(i))
      .filter((code) => (code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f)
    assert.deepStrictEqual(bad, [])
  })

  it.prop("clipTail fits its budget and keeps the end of the text", [Schema.String, Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 500 }))], ([text, max]) => {
    const out = clipTail(text, max)
    if (Buffer.byteLength(text) <= max) {
      assert.strictEqual(out, text)
      return
    }
    const body = out.slice(out.indexOf("\n") + 1)
    assert.isAtMost(Buffer.byteLength(body), max)
    assert.isTrue(text.endsWith(body))
  })

  it.prop("sharesOf never exceeds the total or a text's size", [Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))), Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3000 }))], ([sizes, total]) => {
    const shares = sharesOf(sizes, total)
    assert.isAtMost(shares.reduce((x, y) => x + y, 0), total)
    shares.forEach((share, i) => assert.isAtMost(share, sizes[i] ?? 0))
  })
})

describe("list_prs involvement", () => {
  const searchRoute = new Dynamic(() => ({ data: { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }))

  it.effect.each([["reviewing", "review-requested:@me"], ["authored", "author:@me"], ["all", ""]] as const)("%s", ([involvement, qualifier]) =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const out = textOf(yield* run({ action: "list_prs", involvement }, { graphql: searchRoute }, calls))
      assert.strictEqual(out.includes("review-requested:@me"), qualifier === "review-requested:@me")
      assert.strictEqual(out.includes("author:@me"), qualifier === "author:@me")
    }))

  it.effect("list_issues rejects it", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "list_issues", involvement: "authored" })))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "list_prs only")
    }))
})

describe("watch_checks", () => {
  const open = { ...base }

  it.effect("starts a background watch of the PR and says not to wait for it", () =>
    Effect.gen(function*() {
      const started: Array<unknown> = []
      const reply = yield* runRead({ action: "watch_checks", id: 2 }, { routes: open, watches: fakeWatches(started) })
      assert.deepStrictEqual(started, [{ repo: "o/r", number: 2, url: "https://github.com/o/r/pull/2" }])
      const out = textOf(reply)
      assert.include(out, "Watching CI on o/r#2 at ")
      assert.include(out, "woken by GitHub events when the account has them, else polling every 30 s")
      assert.include(out, "Do not poll")
    }))

  it.effect("watches the current branch's PR when no id is given", () =>
    Effect.gen(function*() {
      const started: Array<unknown> = []
      yield* runRead({ action: "watch_checks" }, {
        routes: { ...open, [`${BASE}/pulls?state=open&head=o%3Afeature`]: [{ number: 2, html_url: "https://github.com/o/r/pull/2" }] },
        watches: fakeWatches(started)
      })
      assert.lengthOf(started, 1)
    }))

  it.effect("refuses a closed PR, and names the watches when MAX_WATCHES are running", () =>
    Effect.gen(function*() {
      const closed = yield* Effect.exit(runRead({ action: "watch_checks", id: 2 }, { routes: { ...open, [`${BASE}/pulls/2`]: pull({ state: "closed" }) } }))
      assert.include(failureOf(closed).message, "o/r#2 is closed, so it has no CI to wait for")
      const full = yield* Effect.exit(runRead({ action: "watch_checks", id: 2 }, { routes: open, watches: fakeWatches([], { kind: "Full", watching: ["o/r#1", "o/r#3"] }) }))
      assert.include(failureOf(full).message, "already watching 2 PRs (o/r#1, o/r#3)")
    }))
})
