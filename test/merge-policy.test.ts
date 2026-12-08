import { assert, describe, it } from "@effect/vitest"
import * as Schema from "effect/Schema"
import { type BranchRule, type MergeSettings, policyLine, policyOf } from "../src/github/mergePolicy.ts"

const open: MergeSettings = {
  isMergeAllowed: true,
  isSquashAllowed: true,
  isRebaseAllowed: true,
  viewerDefault: "MERGE",
  isAutoMergeAllowed: true,
  isBranchDeletedOnMerge: false,
  isQueueEnabled: false
}

const methodsRule = (methods: ReadonlyArray<string>): BranchRule => ({ type: "pull_request", parameters: { allowed_merge_methods: methods } })

describe("policyOf", () => {
  it("allows what the repository allows, with GitHub's suggestion as the default", () => {
    const policy = policyOf(open, [])
    assert.deepStrictEqual(policy.allowed, ["merge", "squash", "rebase"])
    assert.strictEqual(policy.defaultMethod, "merge")
  })

  it("narrows to the methods every branch rule allows (t3code: squash and rebase)", () => {
    const policy = policyOf({ ...open, isMergeAllowed: false, viewerDefault: "SQUASH" }, [{ type: "deletion" }, methodsRule(["squash", "rebase"])])
    assert.deepStrictEqual(policy.allowed, ["squash", "rebase"])
    assert.strictEqual(policy.defaultMethod, "squash")
    assert.deepStrictEqual(policy.limits, ["repository settings turn off merge commits", "a branch rule allows only squash, rebase"])
  })

  it("intersects several rules and drops merge commits under linear history (next.js: squash only)", () => {
    const policy = policyOf(open, [methodsRule(["merge", "squash", "rebase"]), { type: "required_linear_history" }, methodsRule(["squash"])])
    assert.deepStrictEqual(policy.allowed, ["squash"])
    assert.strictEqual(policy.defaultMethod, "squash")
    assert.include(policy.limits.join("; "), "linear history is required")
  })

  it("prefers GitHub's suggestion over the first allowed method", () => {
    assert.strictEqual(policyOf({ ...open, viewerDefault: "REBASE" }, []).defaultMethod, "rebase")
  })

  it("falls back to the first allowed method when GitHub's suggestion is not allowed", () => {
    assert.strictEqual(policyOf({ ...open, viewerDefault: "MERGE" }, [methodsRule(["rebase", "squash"])]).defaultMethod, "squash")
  })

  it("has no default when nothing is allowed", () => {
    const policy = policyOf({ ...open, isSquashAllowed: false, isRebaseAllowed: false }, [methodsRule(["squash"])])
    assert.deepStrictEqual(policy.allowed, [])
    assert.isUndefined(policy.defaultMethod)
  })

  it("sees a merge queue in the PR or in a branch rule", () => {
    assert.isTrue(policyOf({ ...open, isQueueEnabled: true }, []).isQueue)
    assert.isTrue(policyOf(open, [{ type: "merge_queue" }]).isQueue)
    assert.isFalse(policyOf(open, []).isQueue)
  })

  const Method = Schema.Literals(["merge", "squash", "rebase"])
  const Methods = Schema.Array(Method)

  it.prop("the default is always one of the allowed methods, and allowed never grows past the settings", [Schema.Boolean, Schema.Boolean, Schema.Boolean, Methods, Methods], ([m, s, r, a, b]) => {
    const settings = { ...open, isMergeAllowed: m, isSquashAllowed: s, isRebaseAllowed: r }
    const policy = policyOf(settings, [methodsRule(a), methodsRule(b)])
    if (policy.defaultMethod !== undefined) assert.include(policy.allowed, policy.defaultMethod)
    assert.strictEqual(policy.defaultMethod === undefined, policy.allowed.length === 0)
    for (const method of policy.allowed) {
      assert.include(a, method)
      assert.include(b, method)
    }
    assert.isTrue(policy.allowed.every((x) => ({ merge: m, squash: s, rebase: r })[x]))
  })
})

describe("policyLine", () => {
  it("names the methods, the default, the queue and auto-merge in one line", () => {
    const line = policyLine(policyOf({ ...open, isMergeAllowed: false, viewerDefault: "SQUASH", isBranchDeletedOnMerge: true }, [methodsRule(["squash", "rebase"])]))
    assert.strictEqual(
      line,
      "- merge with: squash (default), rebase · merge queue: no · auto-merge allowed: yes · head branch deleted after merge: yes\n  (repository settings turn off merge commits; a branch rule allows only squash, rebase)"
    )
  })
})
