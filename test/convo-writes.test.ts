import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { InvalidRequest, NotFound, PartialWrite } from "../src/actions/action.ts"
import { GhFailed } from "../src/github/gh.ts"
import type { WriteParams } from "../src/spec.ts"
import { askedBy, BASE, Dynamic, failureOf, fieldsOf, type GhCall, type Routes, runWrite, textOf } from "./harness.ts"

const issue = (n: number, extra: Record<string, unknown> = {}) => ({
  title: `Issue ${n}`,
  state: "open",
  html_url: `https://github.com/o/r/issues/${n}`,
  user: { login: "alice" },
  created_at: "2026-01-01T00:00:00Z",
  body: "",
  ...extra
})

const refused = (operation: string, stderr: string) => new GhFailed({ operation, code: 1, stderr, isKilled: false, effect: "write" })

const lastWrite = (calls: ReadonlyArray<GhCall>): GhCall => {
  const call = calls.findLast((c) => c.effect === "write")
  if (call === undefined) throw new Error("no write was sent")
  return call
}

const writes = (calls: ReadonlyArray<GhCall>): ReadonlyArray<GhCall> => calls.filter((c) => c.effect === "write")

const base = { [`${BASE}/issues/1`]: issue(1), [`${BASE}/issues/2`]: issue(2, { pull_request: {} }), [`${BASE}/issues/3`]: issue(3) }

describe("comment", () => {
  it.effect("comments on an issue", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* runWrite({ action: "comment", id: 1, body: "hello" }, {
        routes: { ...base, [`POST ${BASE}/issues/1/comments`]: { html_url: "https://github.com/o/r/issues/1#issuecomment-9" } },
        calls
      })
      assert.deepEqual(fieldsOf(lastWrite(calls).args), [["body", "hello"]])
      assert.include(textOf(reply), "o/r#1")
      assert.include(textOf(reply), "issuecomment-9")
      assert.deepEqual(reply.details, { repo: "o/r", number: 1, entity: "issue", url: "https://github.com/o/r/issues/1#issuecomment-9" })
    }))

  it.effect("comments on the current branch's open PR without an id", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* runWrite({ action: "comment", body: "ship it" }, {
        routes: {
          [`${BASE}/pulls?state=open&head=o%3Afeature`]: [{ number: 2 }],
          [`POST ${BASE}/issues/2/comments`]: { html_url: "https://github.com/o/r/pull/2#issuecomment-1" }
        },
        calls
      })
      assert.deepEqual(fieldsOf(lastWrite(calls).args), [["body", "ship it"]])
      assert.include(textOf(reply), "PR o/r#2")
    }))

  it.effect("comments on a discussion through GraphQL", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* runWrite({ action: "comment", id: 7, body: "thoughts" }, {
        routes: {
          [`${BASE}/issues/7`]: new GhFailed({ operation: "x", code: 1, stderr: "HTTP 404", isKilled: false }),
          graphql: new Dynamic((args) => {
            const query = args.find((a) => a.startsWith("query=")) ?? ""
            return query.includes("addDiscussionComment")
              ? { data: { addDiscussionComment: { comment: { url: "https://github.com/o/r/discussions/7#c1" } } } }
              : { data: { repository: { discussion: { id: "D_7" } } } }
          })
        },
        calls
      })
      const [lookup, post] = calls.filter((c) => c.args[1] === "graphql" && c.operation === "comment")
      assert.deepEqual(fieldsOf(lookup?.args ?? []).filter(([k]) => k !== "query"), [["owner", "o"], ["name", "r"], ["number", "7"]])
      assert.deepEqual(fieldsOf(post?.args ?? []).filter(([k]) => k !== "query"), [["discussionId", "D_7"], ["body", "thoughts"]])
      assert.strictEqual(post?.effect, "write")
      assert.include(textOf(reply), "discussions/7#c1")
    }))

  it.effect("refuses a missing body", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(runWrite({ action: "comment", id: 1 }, { routes: base, calls })))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "body is required")
      assert.lengthOf(calls, 0)
    }))
})

const graphqlRoute = (calls: Array<string> = []) =>
  new Dynamic((args) => {
    const query = args.find((a) => a.startsWith("query=")) ?? ""
    calls.push(query)
    return query.includes("addPullRequestReviewThreadReply")
      ? { data: { addPullRequestReviewThreadReply: { comment: { url: "https://github.com/o/r/pull/2#discussion_r5" } } } }
      : { data: { resolveReviewThread: { thread: { isResolved: true } } } }
  })

describe("reply_thread", () => {
  it.effect("replies only", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* runWrite({ action: "reply_thread", threadId: "PRRT_1", body: "done" }, { routes: { graphql: graphqlRoute() }, calls })
      assert.deepEqual(fieldsOf(lastWrite(calls).args).filter(([k]) => k !== "query"), [["threadId", "PRRT_1"], ["body", "done"]])
      assert.include(textOf(reply), "discussion_r5")
      assert.lengthOf(writes(calls), 1)
    }))

  it.effect("replies then resolves", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const queries: Array<string> = []
      const reply = yield* runWrite({ action: "reply_thread", threadId: "PRRT_1", body: "done", resolved: true }, { routes: { graphql: graphqlRoute(queries) }, calls })
      assert.lengthOf(writes(calls), 2)
      assert.include(queries[0], "addPullRequestReviewThreadReply")
      assert.include(queries[1], "resolveReviewThread(input: { threadId: $threadId })")
      assert.deepEqual(fieldsOf(lastWrite(calls).args).filter(([k]) => k !== "query"), [["threadId", "PRRT_1"]])
      assert.include(textOf(reply), "replied: ")
      assert.include(textOf(reply), "resolved the thread")
    }))

  it.effect("reopens without a reply", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const queries: Array<string> = []
      const reply = yield* runWrite({ action: "reply_thread", threadId: "PRRT_1", resolved: false }, { routes: { graphql: graphqlRoute(queries) }, calls })
      assert.lengthOf(queries, 1)
      assert.include(queries[0], "unresolveReviewThread(input: { threadId: $threadId })")
      assert.strictEqual(textOf(reply), "Review thread PRRT_1: reopened the thread.")
    }))

  it.effect("says the reply was posted when the resolve failed", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(runWrite({ action: "reply_thread", threadId: "PRRT_1", body: "done", resolved: true }, {
        routes: {
          graphql: new Dynamic((args) =>
            (args.find((a) => a.startsWith("query=")) ?? "").includes("addPullRequestReviewThreadReply")
              ? { data: { addPullRequestReviewThreadReply: { comment: { url: "https://github.com/o/r/pull/2#discussion_r5" } } } }
              : refused("reply_thread", "gh: timeout")
          )
        }
      })))
      assert.instanceOf(error, PartialWrite)
      assert.include(error.message, "discussion_r5")
      assert.include(error.message, "gh: timeout")
      assert.deepStrictEqual(error.failed.map((f) => f.label), ["resolve the thread"])
    }))

  it.effect("points at list_review_comments for a bad thread id", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(runWrite({ action: "reply_thread", threadId: "nope", body: "x" }, {
        routes: { graphql: refused("reply_thread", "GraphQL: Could not resolve to a node with the global id of 'nope' (HTTP 200)") }
      })))
      assert.instanceOf(error, NotFound)
      assert.include(error.message, "github list_review_comments")
    }))

  it.effect("points at list_review_comments for a bad thread id on resolve only", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(runWrite({ action: "reply_thread", threadId: "nope", resolved: true }, {
        routes: { graphql: refused("reply_thread", "GraphQL: Could not resolve to a node with the global id of 'nope'") }
      })))
      assert.instanceOf(error, NotFound)
    }))

  it.effect("refuses a missing threadId and an empty request", () =>
    Effect.gen(function*() {
      const noThread = failureOf(yield* Effect.exit(runWrite({ action: "reply_thread", body: "x" }, { routes: {} })))
      assert.instanceOf(noThread, InvalidRequest)
      assert.include(noThread.message, "threadId is required")
      const nothing = failureOf(yield* Effect.exit(runWrite({ action: "reply_thread", threadId: "PRRT_1" }, { routes: {} })))
      assert.instanceOf(nothing, InvalidRequest)
      assert.include(nothing.message, "at least one of body")
    }))
})

describe("create_issue", () => {
  it.effect("sends title, body, labels and assignees in one request", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* runWrite({ action: "create_issue", title: "Bug", body: "It breaks", addLabels: ["bug", "p1"], assignees: ["alice"] }, {
        routes: { [`POST ${BASE}/issues`]: { number: 12, html_url: "https://github.com/o/r/issues/12" } },
        calls
      })
      assert.lengthOf(calls, 1)
      assert.deepEqual(fieldsOf(calls[0]?.args ?? []), [["title", "Bug"], ["body", "It breaks"], ["labels[]", "bug"], ["labels[]", "p1"], ["assignees[]", "alice"]])
      assert.include(textOf(reply), "o/r#12")
      assert.include(textOf(reply), "https://github.com/o/r/issues/12")
      assert.deepEqual(reply.details, { repo: "o/r", number: 12, url: "https://github.com/o/r/issues/12", labels: ["bug", "p1"], assignees: ["alice"] })
    }))

  it.effect("sends only the title when that is all", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* runWrite({ action: "create_issue", title: "Bug" }, {
        routes: { [`POST ${BASE}/issues`]: { number: 13, html_url: "u" } },
        calls
      })
      assert.deepEqual(fieldsOf(calls[0]?.args ?? []), [["title", "Bug"]])
    }))

  it.effect("refuses a missing title", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(runWrite({ action: "create_issue", body: "x" }, { routes: {} })))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "title is required")
    }))
})

const run = (params: WriteParams, routes: Readonly<Record<string, unknown>>, calls: Array<GhCall> = []) => runWrite(params, { routes: { ...base, ...routes }, calls })

describe("update_issue", () => {
  it.effect("closes with a completed reason and edits title and body", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "update_issue", id: 3, title: "New", body: "B", state: "closed" }, { [`PATCH ${BASE}/issues/3`]: { html_url: "https://github.com/o/r/issues/3" } }, calls)
      assert.deepEqual(fieldsOf(lastWrite(calls).args), [["title", "New"], ["body", "B"], ["state", "closed"], ["state_reason", "completed"]])
      assert.include(textOf(reply), "o/r#3")
      assert.include(textOf(reply), "state closed")
    }))

  it.effect("reopens without a reason", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      yield* run({ action: "update_issue", id: 3, state: "open" }, { [`PATCH ${BASE}/issues/3`]: { html_url: "u" } }, calls)
      assert.deepEqual(fieldsOf(lastWrite(calls).args), [["state", "open"]])
    }))

  it.effect("adds labels, removes labels and assigns, each as its own request", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const reply = yield* run({ action: "update_issue", id: 3, addLabels: ["bug"], removeLabels: ["good first issue", "stale"], assignees: ["bob"] }, {
        [`POST ${BASE}/issues/3/labels`]: [],
        [`DELETE ${BASE}/issues/3/labels/good%20first%20issue`]: undefined,
        [`DELETE ${BASE}/issues/3/labels/stale`]: new GhFailed({ operation: "x", code: 1, stderr: "gh: Label does not exist (HTTP 404)", isKilled: false, effect: "write" }),
        [`POST ${BASE}/issues/3/assignees`]: issue(3)
      }, calls)
      const sent = writes(calls).map((c) => [c.args[2], c.args[3], fieldsOf(c.args)] as const)
      assert.deepEqual(sent, [
        ["POST", `${BASE}/issues/3/labels`, [["labels[]", "bug"]]],
        ["DELETE", `${BASE}/issues/3/labels/good%20first%20issue`, []],
        ["DELETE", `${BASE}/issues/3/labels/stale`, []],
        ["POST", `${BASE}/issues/3/assignees`, [["assignees[]", "bob"]]]
      ])
      const text = textOf(reply)
      assert.include(text, "added labels bug")
      assert.include(text, "removed label good first issue")
      assert.include(text, "label stale was not set")
      assert.include(text, "assigned bob")
      assert.deepEqual(reply.details["applied"], ["added labels bug", "removed label good first issue", "label stale was not set", "assigned bob"])
    }))

  it.effect("lists what was applied when a later step fails", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "update_issue", id: 3, title: "New", addLabels: ["bug"], assignees: ["ghost"] }, {
        [`PATCH ${BASE}/issues/3`]: { html_url: "https://github.com/o/r/issues/3" },
        [`POST ${BASE}/issues/3/labels`]: [],
        [`POST ${BASE}/issues/3/assignees`]: new GhFailed({ operation: "update_issue", code: 1, stderr: "gh: Validation Failed (HTTP 422)", isKilled: false, effect: "write" })
      }, calls)))
      assert.instanceOf(error, PartialWrite)
      assert.include(error.message, "HTTP 422")
      assert.include(error.message, "github format id 3")
      assert.deepEqual(error.applied, ["updated title", "added labels bug"])
      assert.deepEqual(error.failed.map((f) => f.label), ["assign ghost"])
    }))

  it.effect("fails as the error itself when the first step fails", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "update_issue", id: 3, title: "New" }, {
        [`PATCH ${BASE}/issues/3`]: new GhFailed({ operation: "update_issue", code: 1, stderr: "gh: Forbidden (HTTP 403)", isKilled: false, effect: "write" })
      })))
      assert.instanceOf(error, GhFailed)
    }))

  it.effect("sends a PR to update_pr", () =>
    Effect.gen(function*() {
      const calls: Array<GhCall> = []
      const error = failureOf(yield* Effect.exit(run({ action: "update_issue", id: 2, title: "x" }, {}, calls)))
      assert.instanceOf(error, InvalidRequest)
      assert.include(error.message, "update_pr")
      assert.lengthOf(writes(calls), 0)
    }))

  it.effect("refuses a discussion", () =>
    Effect.gen(function*() {
      const error = failureOf(yield* Effect.exit(run({ action: "update_issue", id: 9, title: "x" }, { [`${BASE}/issues/9`]: new GhFailed({ operation: "x", code: 1, stderr: "HTTP 404", isKilled: false }) })))
      assert.instanceOf(error, InvalidRequest)
    }))

  it.effect("refuses no change and a missing id", () =>
    Effect.gen(function*() {
      const none = failureOf(yield* Effect.exit(run({ action: "update_issue", id: 3, addLabels: [] }, {})))
      assert.instanceOf(none, InvalidRequest)
      assert.include(none.message, "title, body, state, addLabels, removeLabels or assignees")
      const noId = failureOf(yield* Effect.exit(run({ action: "update_issue", title: "x" }, {})))
      assert.instanceOf(noId, InvalidRequest)
      assert.include(noId.message, "id is required")
    }))
})

describe("previews", () => {
  it.effect.each<[string, WriteParams, Routes, string]>([
    ["comment on an issue", { action: "comment", id: 1, body: "hello" }, base, "Comment on issue o/r#1\n\nComment:\nhello"],
    [
      "comment on the current branch's PR",
      { action: "comment", body: "hi" },
      { ...base, [`${BASE}/pulls?state=open&head=o%3Afeature`]: [{ number: 2 }] },
      "Comment on PR o/r#2\n\nComment:\nhi"
    ],
    [
      "reply_thread replying and resolving",
      { action: "reply_thread", threadId: "PRRT_1", body: "Done.", resolved: true },
      {},
      "Review thread PRRT_1\nResolve it\n\nReply:\nDone."
    ],
    ["reply_thread reopening", { action: "reply_thread", threadId: "PRRT_1", resolved: false }, {}, "Review thread PRRT_1\nReopen it"],
    [
      "create_issue",
      { action: "create_issue", title: "Bug", body: "Steps", addLabels: ["bug"], assignees: ["me"] },
      {},
      "Open an issue in o/r\nTitle: Bug\nLabels: bug\nAssign: me\n\nBody:\nSteps"
    ],
    [
      "update_issue",
      { action: "update_issue", id: 3, state: "closed", addLabels: ["done"], removeLabels: ["wip"], assignees: ["me"] },
      base,
      "Update issue o/r#3\nState: closed\nAdd labels: done\nRemove labels: wip\nAssign: me"
    ]
  ])("%s", ([, params, routes, preview]) =>
    Effect.gen(function*() {
      const outcome = yield* askedBy(params, routes)
      assert.deepStrictEqual(outcome.asked, [preview])
      assert.deepStrictEqual(outcome.writes, [])
    }))

  it.effect("update_issue on a PR is refused before anyone is asked", () =>
    Effect.gen(function*() {
      const { asked, exit } = yield* askedBy({ action: "update_issue", id: 2, title: "T" }, base)
      assert.include(failureOf(exit).message, "use update_pr")
      assert.deepStrictEqual(asked, [])
    }))
})
