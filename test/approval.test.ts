import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { InvalidRequest } from "../src/actions/action.ts"
import type { WriteParams } from "../src/spec.ts"
import { Approval, type Asker, DECLINED_BY_USER, Declined, NO_UI, WRITES_OFF } from "../src/writes/approval.ts"
import { failureOf, type GhCall, runWrite } from "./harness.ts"

/** An approval that records what it was asked, then declines, so no write runs. */
const recorder = (asked: Array<readonly [string, string]>) =>
  Approval.of({ ask: (action, preview) => (asked.push([action, preview]), Effect.fail(new Declined({ action, reason: DECLINED_BY_USER }))) })

describe("previews", () => {
  it.each<[WriteParams, string]>([
    [{ action: "comment", id: 12, body: "Looks good." }, "Comment on o/r#12\n\nComment:\nLooks good."],
    [{ action: "comment", body: "Hi" }, "Comment on the current branch's open PR in o/r\n\nComment:\nHi"],
    [
      { action: "create_pr", title: "Fix it", body: "Closes #3", draft: true, addLabels: ["bug"], reviewers: ["alice", "org/team"] },
      "Open a draft PR in o/r from the current branch into the default branch\nTitle: Fix it\nLabels: bug\nReviewers: alice, org/team\n\nBody:\nCloses #3"
    ],
    [{ action: "create_pr", title: "Fix it", head: "me:fix", base: "main" }, "Open a PR in o/r from me:fix into main\nTitle: Fix it"],
    [
      { action: "update_pr", id: 12, title: "New", state: "closed", ready: true, addLabels: ["a"], removeLabels: ["b"], reviewers: ["bob"], body: "Text" },
      "Update o/r#12\nTitle: New\nState: closed\nMark ready for review\nAdd labels: a\nRemove labels: b\nRequest review from: bob\n\nBody:\nText"
    ],
    [{ action: "update_pr", ready: false }, "Update the current branch's open PR in o/r\nConvert to draft"],
    [
      { action: "merge_pr", id: 12, expectedHeadSha: "abcdef1234567" },
      "Merge o/r#12 at abcdef1\nMethod: the repository's default\nOn a branch with a merge queue, it joins the queue instead."
    ],
    [
      { action: "merge_pr", id: 12, expectedHeadSha: "abcdef1234567", method: "squash", auto: true },
      "Enable auto-merge on o/r#12 at abcdef1\nMethod: squash\nOn a branch with a merge queue, it joins the queue instead."
    ],
    [{ action: "review_pr", id: 12, verdict: "approve", expectedHeadSha: "abcdef1234567" }, "Approve o/r#12 at abcdef1"],
    [
      {
        action: "review_pr",
        id: 12,
        verdict: "request_changes",
        body: "See inline.",
        comments: [{ path: "a.ts", line: 4, body: "Off by one." }, { path: "b.ts", startLine: 2, line: 5, side: "old", body: "Why?" }]
      },
      "Request changes on o/r#12\n\nReview:\nSee inline.\n\nOn a.ts:4:\nOff by one.\n\nOn b.ts:2 to 5 (old side):\nWhy?"
    ],
    [{ action: "rerun_checks", id: 12 }, "Re-run the failing checks on o/r#12"],
    [{ action: "rerun_checks", check: "build" }, "Re-run the check \"build\" on the current branch's open PR in o/r"],
    [{ action: "reply_thread", threadId: "PRRT_1", body: "Done.", resolved: true }, "Review thread PRRT_1 in o/r\nResolve it\n\nReply:\nDone."],
    [{ action: "reply_thread", threadId: "PRRT_1", resolved: false }, "Review thread PRRT_1 in o/r\nReopen it"],
    [
      { action: "create_issue", title: "Bug", body: "Steps", addLabels: ["bug"], assignees: ["me"] },
      "Open an issue in o/r\nTitle: Bug\nLabels: bug\nAssign: me\n\nBody:\nSteps"
    ],
    [
      { action: "update_issue", id: 3, state: "closed", addLabels: ["done"], removeLabels: ["wip"], assignees: ["me"] },
      "Update issue o/r#3\nState: closed\nAdd labels: done\nRemove labels: wip\nAssign: me"
    ]
  ])("%j asks with its preview and sends nothing when declined", (params, preview) =>
    Effect.gen(function*() {
      const asked: Array<readonly [string, string]> = []
      const calls: Array<GhCall> = []
      const exit = yield* Effect.exit(runWrite(params, { routes: {}, calls, approval: recorder(asked) }))
      assert.instanceOf(failureOf(exit), Declined)
      assert.deepStrictEqual(asked, [[params.action, preview]])
      assert.deepStrictEqual(calls, [])
    }).pipe(Effect.runPromise))

  it("asks nothing for a request that does not parse", () =>
    Effect.gen(function*() {
      const asked: Array<readonly [string, string]> = []
      const exit = yield* Effect.exit(runWrite({ action: "comment", id: 12 }, { routes: {}, approval: recorder(asked) }))
      assert.instanceOf(failureOf(exit), InvalidRequest)
      assert.deepStrictEqual(asked, [])
    }).pipe(Effect.runPromise))
})

interface Dialog {
  readonly title: string
  readonly message: string
}

/** A UI whose confirm records each dialog and answers `answer`. */
const withUI = (answer: boolean, dialogs: Array<Dialog>): Asker => ({
  hasUI: true,
  ui: { confirm: async (title, message) => (dialogs.push({ title, message }), answer) }
})

const noUI: Asker = { hasUI: false, ui: withUI(true, []).ui }

const ask = (approval: Approval["Service"]) => Effect.runPromiseExit(approval.ask("comment", "Comment on o/r#12"))

const reasonOf = async (approval: Approval["Service"]): Promise<string | undefined> => {
  const exit = await ask(approval)
  if (Exit.isSuccess(exit)) return undefined
  const error = failureOf(exit)
  return error instanceof Declined ? error.reason : String(error)
}

describe("Approval.forMode", () => {
  it("allow runs every write without asking", async () => {
    const dialogs: Array<Dialog> = []
    assert.isUndefined(await reasonOf(Approval.forMode("allow", withUI(false, dialogs))))
    assert.deepStrictEqual(dialogs, [])
  })

  it("off refuses every write", async () => {
    assert.strictEqual(await reasonOf(Approval.forMode("off", withUI(true, []))), WRITES_OFF)
  })

  it("confirm asks with the action and its preview, and runs the write on yes", async () => {
    const dialogs: Array<Dialog> = []
    assert.isUndefined(await reasonOf(Approval.forMode("confirm", withUI(true, dialogs))))
    assert.deepStrictEqual(dialogs, [{ title: "Allow github_write comment?", message: "Comment on o/r#12" }])
  })

  it("confirm declines on no", async () => {
    assert.strictEqual(await reasonOf(Approval.forMode("confirm", withUI(false, []))), DECLINED_BY_USER)
  })

  it("confirm refuses without a UI to ask in", async () => {
    assert.strictEqual(await reasonOf(Approval.forMode("confirm", noUI)), NO_UI)
  })
})
