import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { InvalidRequest, NotFound, PartialWrite } from "../src/actions/action.ts"
import { GhFailed } from "../src/github/gh.ts"
import type { WriteParams } from "../src/spec.ts"
import { askedBy, BASE, Dynamic, failureOf, fieldsOf, type GhCall, runWrite, type Routes, textOf } from "./harness.ts"

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"
const URL2 = "https://github.com/o/r/pull/2"

const pull = (extra: Record<string, unknown> = {}) => ({
  number: 2,
  title: "Add thing",
  state: "open",
  draft: false,
  user: { login: "alice" },
  html_url: URL2,
  node_id: "PR_node2",
  head: { ref: "feature", sha: SHA },
  base: { ref: "main" },
  ...extra
})

const refused = (stderr: string) => new GhFailed({ operation: "x", code: 1, stderr, isKilled: false, effect: "write" })

const CURRENT = `${BASE}/pulls?state=open&head=o%3Afeature`

/** The current branch's PR is #2, and #2 is readable. */
const ON_PR2: Routes = { [CURRENT]: [{ number: 2, html_url: URL2 }], [`${BASE}/pulls/2`]: pull() }

const REPO_SETTINGS = { default_branch: "main", allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: true }

/** What each write sent, keyed `METHOD path` (or `graphql`), in call order. */
const writesOf = (calls: ReadonlyArray<GhCall>) =>
  calls.filter((c) => c.effect === "write").map((c) => ({
    route: c.args[1] === "graphql" ? "graphql" : `${c.args[2]} ${c.args[3]}`,
    fields: fieldsOf(c.args).filter(([name]) => name !== "query")
  }))

const run = (params: WriteParams, routes: Routes, calls: Array<GhCall> = []) => runWrite(params, { routes, calls })

describe("create_pr", () => {
  const created = { number: 5, html_url: "https://github.com/o/r/pull/5" }

  it.effect("opens a PR from the current branch into the default branch, then labels and requests review", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "create_pr", title: "Add thing", draft: true, addLabels: ["bug", "ui"], reviewers: ["alice", "acme/core"] }, {
        [CURRENT]: [],
        [BASE]: REPO_SETTINGS,
        "POST /repos/o/r/pulls": created,
        "POST /repos/o/r/issues/5/labels": [],
        "POST /repos/o/r/pulls/5/requested_reviewers": {}
      }, calls)
      assert.deepStrictEqual(writesOf(calls), [
        { route: "POST /repos/o/r/pulls", fields: [["title", "Add thing"], ["body", ""], ["head", "feature"], ["base", "main"], ["draft", "true"]] },
        { route: "POST /repos/o/r/issues/5/labels", fields: [["labels[]", "bug"], ["labels[]", "ui"]] },
        { route: "POST /repos/o/r/pulls/5/requested_reviewers", fields: [["reviewers[]", "alice"], ["team_reviewers[]", "core"]] }
      ])
      assert.include(textOf(reply), "Opened o/r#5 (feature into main, draft): https://github.com/o/r/pull/5")
      assert.include(textOf(reply), "- added labels bug, ui")
      assert.include(textOf(reply), "- requested review from alice, acme/core")
      assert.deepStrictEqual(reply.details, {
        repo: "o/r",
        number: 5,
        url: created.html_url,
        head: "feature",
        base: "main",
        isDraft: true,
        isCreated: true,
        applied: ["added labels bug, ui", "requested review from alice, acme/core"]
      })
    }))

  it.effect("uses the given head and base, looking for an open PR under the fork owner", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* run({ action: "create_pr", title: "T", body: "B", head: "fork:topic/x", base: "dev" }, {
        [`${BASE}/pulls?state=open&head=fork%3Atopic%2Fx`]: [],
        "POST /repos/o/r/pulls": created
      }, calls)
      assert.deepStrictEqual(writesOf(calls), [
        { route: "POST /repos/o/r/pulls", fields: [["title", "T"], ["body", "B"], ["head", "fork:topic/x"], ["base", "dev"], ["draft", "false"]] }
      ])
    }))

  it.effect("returns the open PR and changes nothing", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "create_pr", title: "Add thing" }, { [CURRENT]: [{ number: 2, html_url: URL2 }] }, calls)
      assert.include(textOf(reply), `o/r#2 is already open from o:feature: ${URL2}`)
      assert.deepStrictEqual(reply.details, { repo: "o/r", number: 2, url: URL2, head: "o:feature", isCreated: false })
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("tells the caller to push when GitHub has no such head", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "create_pr", title: "T" }, {
        [CURRENT]: [],
        [BASE]: REPO_SETTINGS,
        "POST /repos/o/r/pulls": refused("gh: Validation Failed (HTTP 422) head: invalid")
      })))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "git push -u origin feature")
      assert.include(error.message, "Nothing was created")
    }))

  it.effect("reports the PR and the failed follow-up when labels fail after it was created", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "create_pr", title: "T", addLabels: ["nope"], reviewers: ["alice"] }, {
        [CURRENT]: [],
        [BASE]: REPO_SETTINGS,
        "POST /repos/o/r/pulls": created,
        "POST /repos/o/r/issues/5/labels": refused("gh: Forbidden (HTTP 403)"),
        "POST /repos/o/r/pulls/5/requested_reviewers": {}
      }, calls)))
      assert.instanceOf(error, PartialWrite)
      assert.include(error.message, created.html_url)
      assert.include(error.message, "HTTP 403")
      assert.include(error.message, "github pr_overview id 5")
      assert.deepStrictEqual(error.applied, ["opened o/r#5 (feature into main)"])
      assert.deepStrictEqual(error.failed.map((f) => f.label), ["add labels nope"])
      assert.deepStrictEqual(error.skipped, ["request review from alice"])
      assert.lengthOf(writesOf(calls), 2)
    }))

  it.effect("asks for a title", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "create_pr" }, {})))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "title is required")
    }))
})

describe("update_pr", () => {
  it.effect("applies every requested change in order and reports each", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({
        action: "update_pr",
        title: "New title",
        body: "New body",
        state: "closed",
        ready: false,
        addLabels: ["bug"],
        removeLabels: ["old label", "ghost"],
        reviewers: ["alice"]
      }, {
        ...ON_PR2,
        "PATCH /repos/o/r/pulls/2": {},
        graphql: {},
        "POST /repos/o/r/issues/2/labels": [],
        "DELETE /repos/o/r/issues/2/labels/old%20label": [],
        "POST /repos/o/r/pulls/2/requested_reviewers": {}
      }, calls)
      assert.deepStrictEqual(writesOf(calls), [
        { route: "PATCH /repos/o/r/pulls/2", fields: [["title", "New title"], ["body", "New body"], ["state", "closed"]] },
        { route: "graphql", fields: [["id", "PR_node2"]] },
        { route: "POST /repos/o/r/issues/2/labels", fields: [["labels[]", "bug"]] },
        { route: "DELETE /repos/o/r/issues/2/labels/old%20label", fields: [] },
        { route: "DELETE /repos/o/r/issues/2/labels/ghost", fields: [] },
        { route: "POST /repos/o/r/pulls/2/requested_reviewers", fields: [["reviewers[]", "alice"]] }
      ])
      assert.deepStrictEqual(reply.details?.["applied"], [
        "updated title, body, state closed",
        "converted to draft",
        "added labels bug",
        "removed label old label",
        "label ghost was not set",
        "requested review from alice"
      ])
      assert.include(textOf(reply), `Updated o/r#2: ${URL2}`)
    }))

  it.effect("marks a draft ready through GraphQL and skips a PR already ready", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* run({ action: "update_pr", ready: true }, { [CURRENT]: [{ number: 2, html_url: URL2 }], [`${BASE}/pulls/2`]: pull({ draft: true }), graphql: {} }, calls)
      const [only] = calls.filter((c) => c.effect === "write")
      assert.include(only?.args.join(" "), "markPullRequestReadyForReview")
      const withTitle = yield* run({ action: "update_pr", ready: true, title: "T" }, { ...ON_PR2, "PATCH /repos/o/r/pulls/2": {} })
      assert.deepStrictEqual(withTitle.details?.["applied"], ["updated title", "was already ready for review"])
    }))

  it.effect("changes nothing and asks nothing when ready is all it was asked and the PR is ready already", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "update_pr", ready: true }, ON_PR2, calls)
      assert.strictEqual(textOf(reply), "o/r#2 is ready for review already: https://github.com/o/r/pull/2\nNothing was changed.")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("lists what was applied before a step failed, and stops", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "update_pr", title: "T", addLabels: ["bug"], reviewers: ["alice"] }, {
        ...ON_PR2,
        "PATCH /repos/o/r/pulls/2": {},
        "POST /repos/o/r/issues/2/labels": refused("gh: Unprocessable (HTTP 422)"),
        "POST /repos/o/r/pulls/2/requested_reviewers": {}
      }, calls)))
      assert.instanceOf(error, PartialWrite)
      assert.include(error.message, "only in part")
      assert.include(error.message, URL2)
      assert.deepStrictEqual(error.applied, ["updated title"])
      assert.deepStrictEqual(error.failed.map((f) => f.label), ["add labels bug"])
      assert.deepStrictEqual(error.skipped, ["request review from alice"])
      assert.lengthOf(writesOf(calls), 2)
    }))

  it.effect("fails outright when the first step fails", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "update_pr", title: "T" }, { ...ON_PR2, "PATCH /repos/o/r/pulls/2": refused("gh: Forbidden (HTTP 403)") })))
      assert.instanceOf(error, GhFailed)
    }))

  it.effect("names the changes when none is requested", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "update_pr", id: 2 }, {})))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "title, body, state, ready, addLabels, removeLabels, reviewers")
    }))
})

/** GraphQL answers for merge_pr: the merge settings, a queue entry at position 3, `{}` for other mutations. */
const mergeGraphql = (settings: Record<string, unknown> = {}) =>
  new Dynamic((args) =>
    args.some((a) => a.includes("mergeCommitAllowed"))
      ? {
        data: {
          repository: {
            mergeCommitAllowed: false,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
            autoMergeAllowed: true,
            deleteBranchOnMerge: false,
            pullRequest: { isMergeQueueEnabled: false },
            ...settings
          }
        }
      }
      : args.some((a) => a.includes("enqueuePullRequest"))
      ? { data: { enqueuePullRequest: { mergeQueueEntry: { position: 3 } } } }
      : {})

const RULES = `${BASE}/rules/branches/main`

/** PR #2 on a repository like t3code: no merge commits, squash suggested, and a branch rule allowing squash and rebase. */
const MERGEABLE: Routes = {
  ...ON_PR2,
  graphql: mergeGraphql(),
  [RULES]: [{ type: "deletion" }, { type: "pull_request", parameters: { allowed_merge_methods: ["squash", "rebase"] } }]
}

const MERGED = { sha: "ffff000", merged: true, message: "Pull Request successfully merged" }

describe("merge_pr", () => {
  it.effect("merges with GitHub's suggested method when none is named, and reports the merge commit", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "merge_pr", expectedHeadSha: SHA.slice(0, 7) }, { ...MERGEABLE, "PUT /repos/o/r/pulls/2/merge": MERGED }, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "PUT /repos/o/r/pulls/2/merge", fields: [["sha", SHA], ["merge_method", "squash"]] }])
      assert.include(textOf(reply), "Merged o/r#2 (squash)")
      assert.include(textOf(reply), "Merge commit ffff000")
      assert.deepStrictEqual(reply.details, {
        repo: "o/r",
        number: 2,
        url: URL2,
        method: "squash",
        headSha: SHA,
        mergeSha: "ffff000",
        isAuto: false,
        isMerged: true
      })
    }))

  it.effect("uses the named method when it is allowed", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* run({ action: "merge_pr", expectedHeadSha: SHA, method: "rebase" }, { ...MERGEABLE, "PUT /repos/o/r/pulls/2/merge": MERGED }, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "PUT /repos/o/r/pulls/2/merge", fields: [["sha", SHA], ["merge_method", "rebase"]] }])
    }))

  it.effect("refuses a method the repository or its branch rules do not allow, naming the allowed ones and the default", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: SHA, method: "merge" }, MERGEABLE, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "o/r#2 cannot be merged with merge: allowed are squash (default), rebase")
      assert.include(error.message, "repository settings turn off merge commits")
      assert.include(error.message, "Nothing was changed")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("refuses when settings and rules leave no method", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const routes = { ...MERGEABLE, [RULES]: [{ type: "pull_request", parameters: { allowed_merge_methods: ["merge"] } }] }
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: SHA }, routes, calls)))
      assert.include(error.message, "no merge method is allowed on o/r#2")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("adds the PR to the merge queue when its base branch has one, instead of merging directly", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const routes = { ...MERGEABLE, [RULES]: [{ type: "merge_queue" }] }
      const reply = yield* run({ action: "merge_pr", expectedHeadSha: SHA, method: "rebase" }, routes, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "graphql", fields: [["id", "PR_node2"], ["oid", SHA]] }])
      assert.include(calls.find((c) => c.effect === "write")?.args.join(" "), "enqueuePullRequest")
      assert.include(textOf(reply), "Added o/r#2 to the merge queue for main at a1b2c3d, position 3")
      assert.include(textOf(reply), "the queue merges with its own method; rebase was not used")
      assert.strictEqual(reply.details?.["isQueued"], true)
    }))

  it.effect("on a queued branch, auto-merge names no method: the queue picks it", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "merge_pr", expectedHeadSha: SHA, auto: true }, { ...MERGEABLE, graphql: mergeGraphql({ pullRequest: { isMergeQueueEnabled: true } }) }, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "graphql", fields: [["id", "PR_node2"], ["oid", SHA]] }])
      assert.include(textOf(reply), "It joins the merge queue for main when the required checks and reviews pass")
    }))

  it.effect("enables auto-merge through GraphQL at the head it checked", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "merge_pr", expectedHeadSha: SHA, auto: true, method: "squash" }, MERGEABLE, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "graphql", fields: [["id", "PR_node2"], ["method", "SQUASH"], ["oid", SHA]] }])
      assert.include(textOf(reply), "GitHub merges it when the required checks and reviews pass")
      assert.deepStrictEqual(reply.details?.["isMerged"], false)
      assert.deepStrictEqual(reply.details?.["isAuto"], true)
    }))

  it.effect("refuses auto-merge when the repository turns it off", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: SHA, auto: true }, { ...MERGEABLE, graphql: mergeGraphql({ autoMergeAllowed: false }) }, calls)))
      assert.include(error.message, "auto-merge is turned off in o/r's settings")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("refuses a draft, pointing at update_pr ready", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: SHA }, { ...MERGEABLE, [`${BASE}/pulls/2`]: pull({ draft: true }) }, calls)))
      assert.include(error.message, "o/r#2 is a draft")
      assert.include(error.message, "github_write update_pr with ready: true")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("says when GitHub deletes the head branch after the merge", () =>
    Effect.gen(function*() {
      const reply = yield* run({ action: "merge_pr", expectedHeadSha: SHA }, { ...MERGEABLE, graphql: mergeGraphql({ deleteBranchOnMerge: true }), "PUT /repos/o/r/pulls/2/merge": MERGED })
      assert.include(textOf(reply), "GitHub deletes the head branch feature")
    }))

  it.effect("requires expectedHeadSha, pointing at pr_overview", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", id: 2 }, {})))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "expectedHeadSha is required")
      assert.include(error.message, "github pr_overview")
    }))

  it.effect("refuses a PR that is not open, naming its state", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: SHA }, {
        [CURRENT]: [{ number: 2, html_url: URL2 }],
        [`${BASE}/pulls/2`]: pull({ state: "closed", merged: true })
      }, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "o/r#2 is merged, not open")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("refuses when the head moved", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: "deadbee" }, ON_PR2, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, `head moved from deadbee to ${SHA}; re-read the PR and review the new commits`)
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect.each(["", "a1", "a1b2c3", "not-a-sha"])("refuses %j as expectedHeadSha before calling GitHub, since a short prefix matches unread heads", (sha) =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "merge_pr", expectedHeadSha: sha }, ON_PR2, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "at least 7 hex characters")
      assert.deepStrictEqual(calls, [])
    }))

  it.effect("refuses a short expectedHeadSha on approve too", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "review_pr", verdict: "approve", expectedHeadSha: "a1" }, ON_PR2, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.deepStrictEqual(calls, [])
    }))
})

describe("review_pr", () => {
  const review = { id: 9, html_url: `${URL2}#pullrequestreview-9` }

  it.effect("approves at the head it checked", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "review_pr", verdict: "approve", expectedHeadSha: SHA }, { ...ON_PR2, "POST /repos/o/r/pulls/2/reviews": review }, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "POST /repos/o/r/pulls/2/reviews", fields: [["commit_id", SHA], ["event", "APPROVE"]] }])
      assert.include(textOf(reply), review.html_url)
      assert.deepStrictEqual(reply.details, {
        repo: "o/r",
        number: 2,
        url: URL2,
        reviewUrl: review.html_url,
        reviewId: 9,
        verdict: "approve",
        headSha: SHA,
        comments: 0
      })
    }))

  it.effect("sends line comments with sides and multi-line ranges", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* run({
        action: "review_pr",
        verdict: "request_changes",
        body: "Please fix",
        comments: [
          { path: "a.ts", line: 3, body: "here" },
          { path: "b.ts", line: 9, startLine: 5, side: "old", body: "range" }
        ]
      }, { ...ON_PR2, "POST /repos/o/r/pulls/2/reviews": review }, calls)
      assert.deepStrictEqual(writesOf(calls), [{
        route: "POST /repos/o/r/pulls/2/reviews",
        fields: [
          ["commit_id", SHA],
          ["event", "REQUEST_CHANGES"],
          ["body", "Please fix"],
          ["comments[][path]", "a.ts"],
          ["comments[][line]", "3"],
          ["comments[][side]", "RIGHT"],
          ["comments[][body]", "here"],
          ["comments[][path]", "b.ts"],
          ["comments[][line]", "9"],
          ["comments[][side]", "LEFT"],
          ["comments[][start_line]", "5"],
          ["comments[][start_side]", "LEFT"],
          ["comments[][body]", "range"]
        ]
      }])
    }))

  it.effect("comments without a head check", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* run({ action: "review_pr", verdict: "comment", body: "Nice" }, { ...ON_PR2, "POST /repos/o/r/pulls/2/reviews": review }, calls)
      assert.deepStrictEqual(writesOf(calls)[0]?.fields, [["commit_id", SHA], ["event", "COMMENT"], ["body", "Nice"]])
    }))

  it.effect("refuses an approval without expectedHeadSha", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "review_pr", id: 2, verdict: "approve" }, {})))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "expectedHeadSha is required to approve")
    }))

  it.effect("refuses an approval when the head moved", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "review_pr", verdict: "approve", expectedHeadSha: "deadbee" }, ON_PR2, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "head moved from deadbee")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("needs a verdict, and a body or comments to request changes or comment", () =>
    Effect.gen(function*() {
      const none = failureOf(yield* Effect.exit(run({ action: "review_pr", id: 2 }, {})))
      assert.include(none.message, "verdict is required")
      const empty = failureOf(yield* Effect.exit(run({ action: "review_pr", id: 2, verdict: "request_changes" }, {})))
      assert.include(empty.message, "request_changes needs body or comments")
    }))

  it.effect("refuses a startLine at or after line", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({
        action: "review_pr",
        id: 2,
        verdict: "comment",
        comments: [{ path: "a.ts", line: 4, startLine: 4, body: "x" }]
      }, {})))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "startLine 4 must be below line 4")
    }))
})

const checkRun = (id: number, name: string, app: string, conclusion: string | null) => ({
  id,
  app: { slug: app },
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  html_url: `https://github.com/o/r/runs/${id}`,
  started_at: null,
  completed_at: null
})
/** The check runs and commit statuses on PR #2's head. */
const withChecks = (runs: unknown, statuses: ReadonlyArray<unknown> = []): Routes => ({
  [`${BASE}/commits/${SHA}/check-runs`]: runs,
  [`${BASE}/commits/${SHA}/status`]: { statuses }
})

describe("rerun_checks", () => {
  const checks = {
    check_runs: [checkRun(11, "build", "github-actions", "failure"), checkRun(12, "lint", "github-actions", "success"), checkRun(13, "codecov", "codecov", "timed_out")]
  }
  const prStatus = { id: 4, context: "PR", state: "failure", description: null, target_url: "https://reports.example/PR=2" }

  it.effect("re-runs each failing check through the endpoint of its app", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "rerun_checks" }, {
        ...ON_PR2,
        ...withChecks(checks),
        "POST /repos/o/r/actions/jobs/11/rerun": {},
        "POST /repos/o/r/check-runs/13/rerequest": {}
      }, calls)
      assert.deepStrictEqual(writesOf(calls), [
        { route: "POST /repos/o/r/actions/jobs/11/rerun", fields: [] },
        { route: "POST /repos/o/r/check-runs/13/rerequest", fields: [] }
      ])
      assert.deepStrictEqual(reply.details, { repo: "o/r", number: 2, url: URL2, headSha: SHA, rerun: ["build", "codecov"], notRerun: [] })
      assert.include(textOf(reply), "Re-ran 2 checks")
    }))

  it.effect("re-runs the failing check runs and names a failing commit status it cannot re-run", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "rerun_checks" }, {
        ...ON_PR2,
        ...withChecks({ check_runs: [checkRun(11, "build", "github-actions", "failure")] }, [prStatus]),
        "POST /repos/o/r/actions/jobs/11/rerun": {}
      }, calls)
      assert.deepStrictEqual(writesOf(calls), [{ route: "POST /repos/o/r/actions/jobs/11/rerun", fields: [] }])
      assert.include(textOf(reply), "Not re-run: PR is a commit status, set by whatever reports it; re-run it there: https://reports.example/PR=2")
      assert.deepStrictEqual(reply.details?.["notRerun"], ["PR"])
    }))

  it.effect("refuses a named commit status, changing nothing", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "rerun_checks", check: "pr" }, { ...ON_PR2, ...withChecks(checks, [prStatus]) }, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "PR is a commit status, set by whatever reports it; re-run it there: https://reports.example/PR=2. Nothing was changed.")
      assert.deepStrictEqual(writesOf(calls), [])
    }))

  it.effect("re-runs the named check, ignoring case, even when it passed", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "rerun_checks", check: "LINT" }, { ...ON_PR2, ...withChecks(checks), "POST /repos/o/r/actions/jobs/12/rerun": {} }, calls)
      assert.deepStrictEqual(reply.details?.["rerun"], ["lint"])
      assert.lengthOf(writesOf(calls), 1)
    }))

  it.effect("lists the check names when the named one is absent", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "rerun_checks", check: "deploy" }, { ...ON_PR2, ...withChecks(checks) })))
      assert.instanceOf(error, NotFound)
      assert.include(error.message, "build, codecov, lint")
    }))

  it.effect("reports a check that could not be re-run next to those that were", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "rerun_checks" }, {
        ...ON_PR2,
        ...withChecks(checks),
        "POST /repos/o/r/actions/jobs/11/rerun": refused("gh: Forbidden (HTTP 403) Must have admin rights"),
        "POST /repos/o/r/check-runs/13/rerequest": {}
      })))
      assert.instanceOf(error, PartialWrite)
      assert.include(error.message, "Must have admin rights")
      assert.deepStrictEqual(error.applied, ["re-ran codecov"])
      assert.deepStrictEqual(error.failed.map((f) => f.label), ["re-run build"])
    }))

  it.effect("says so and changes nothing when no check is failing", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "rerun_checks" }, { ...ON_PR2, ...withChecks({ check_runs: [checkRun(12, "lint", "github-actions", "success")] }) }, calls)
      assert.include(textOf(reply), "No failing checks")
      assert.deepStrictEqual(writesOf(calls), [])
    }))
})

describe("previews", () => {
  it.effect.each<[string, WriteParams, Routes, string]>([
    [
      "create_pr from the current branch into the default one",
      { action: "create_pr", title: "Add thing", body: "Closes #3", draft: true, addLabels: ["bug"], reviewers: ["alice"] },
      { [CURRENT]: [], [BASE]: REPO_SETTINGS },
      "Open a draft PR in o/r from feature into main\nTitle: Add thing\nLabels: bug\nReviewers: alice\n\nBody:\nCloses #3"
    ],
    [
      "update_pr on the current branch's PR, a draft",
      { action: "update_pr", title: "New", ready: true, removeLabels: ["wip"], body: "Text" },
      { [CURRENT]: [{ number: 2, html_url: URL2 }], [`${BASE}/pulls/2`]: pull({ draft: true }) },
      "Update o/r#2\nTitle: New\nMark ready for review\nRemove labels: wip\n\nBody:\nText"
    ],
    [
      "update_pr asking for a state the PR is in already",
      { action: "update_pr", ready: true, addLabels: ["ok"] },
      ON_PR2,
      "Update o/r#2\nAlready ready for review: left as is\nAdd labels: ok"
    ],
    [
      "merge_pr with the suggested method, the branch deleted after",
      { action: "merge_pr", expectedHeadSha: SHA },
      { ...MERGEABLE, graphql: mergeGraphql({ deleteBranchOnMerge: true }) },
      "Squash-merge o/r#2 at a1b2c3d into main\nThen GitHub deletes the branch feature"
    ],
    [
      "merge_pr with auto-merge",
      { action: "merge_pr", expectedHeadSha: SHA, method: "rebase", auto: true },
      MERGEABLE,
      "Enable auto-merge (rebase) on o/r#2 at a1b2c3d: GitHub merges it into main once the required checks and reviews pass"
    ],
    [
      "merge_pr on a branch with a merge queue",
      { action: "merge_pr", expectedHeadSha: SHA, method: "squash" },
      { ...MERGEABLE, graphql: mergeGraphql({ pullRequest: { isMergeQueueEnabled: true } }) },
      "Add o/r#2 at a1b2c3d to the merge queue for main\nsquash is not used: the queue merges with its own method"
    ],
    [
      "review_pr with line comments",
      {
        action: "review_pr",
        verdict: "request_changes",
        body: "See inline.",
        comments: [{ path: "a.ts", line: 4, body: "Off by one." }, { path: "b.ts", startLine: 2, line: 5, side: "old", body: "Why?" }]
      },
      ON_PR2,
      "Request changes on o/r#2 at a1b2c3d\n\nReview:\nSee inline.\n\nOn a.ts:4:\nOff by one.\n\nOn b.ts:2 to 5 (old side):\nWhy?"
    ],
    [
      "rerun_checks naming the failing runs and the status it leaves",
      { action: "rerun_checks" },
      {
        ...ON_PR2,
        ...withChecks(
          { check_runs: [checkRun(11, "build", "github-actions", "failure"), checkRun(12, "lint", "github-actions", "success"), checkRun(13, "codecov", "codecov", "timed_out")] },
          [{ id: 4, context: "PR", state: "failure", description: null, target_url: null }]
        )
      },
      "Re-run 2 checks on o/r#2 at a1b2c3d:\n- build\n- codecov\nNot re-run: PR, a commit status"
    ]
  ])("%s", ([, params, routes, preview]) =>
    Effect.gen(function*() {
      const { asked, writes } = yield* askedBy(params, routes)
      assert.deepStrictEqual(asked, [preview])
      assert.deepStrictEqual(writes, [])
    }))

  it.effect.each<[string, WriteParams, Routes]>([
    ["create_pr when the branch has an open PR already", { action: "create_pr", title: "T" }, { [CURRENT]: [{ number: 2, html_url: URL2 }] }],
    ["update_pr asking only for the state the PR is in", { action: "update_pr", ready: true }, ON_PR2],
    ["rerun_checks with no failing check", { action: "rerun_checks" }, { ...ON_PR2, ...withChecks({ check_runs: [checkRun(12, "lint", "github-actions", "success")] }) }]
  ])("%s replies without asking", ([, params, routes]) =>
    Effect.gen(function*() {
      const { asked, exit, writes } = yield* askedBy(params, routes)
      assert.isTrue(Exit.isSuccess(exit))
      assert.deepStrictEqual(asked, [])
      assert.deepStrictEqual(writes, [])
    }))

  it.effect.each<[string, WriteParams, Routes, string]>([
    ["merge_pr on a draft", { action: "merge_pr", expectedHeadSha: SHA }, { ...MERGEABLE, [`${BASE}/pulls/2`]: pull({ draft: true }) }, "is a draft"],
    ["merge_pr after the head moved", { action: "merge_pr", expectedHeadSha: "0000000" }, MERGEABLE, "0000000"],
    ["merge_pr with a method the rules do not allow", { action: "merge_pr", expectedHeadSha: SHA, method: "merge" }, MERGEABLE, "cannot be merged with merge"],
    ["review_pr approving a head that moved", { action: "review_pr", verdict: "approve", expectedHeadSha: "0000000" }, ON_PR2, "0000000"]
  ])("%s is refused before anyone is asked", ([, params, routes, reason]) =>
    Effect.gen(function*() {
      const { asked, exit, writes } = yield* askedBy(params, routes)
      const error = failureOf(exit)
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, reason)
      assert.deepStrictEqual(asked, [])
      assert.deepStrictEqual(writes, [])
    }))
})
