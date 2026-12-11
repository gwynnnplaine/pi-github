import { assert, describe, it } from "@effect/vitest"
import { ghWrite } from "../src/writes/guard.ts"

describe("ghWrite", () => {
  it.each([
    ["gh pr create --fill", "gh pr create"],
    ["gh pr merge 12 --squash", "gh pr merge"],
    ["gh pr comment 12 --body hi", "gh pr comment"],
    ["gh pr review 12 --approve", "gh pr review"],
    ["gh pr close 12", "gh pr close"],
    ["gh pr reopen 12", "gh pr reopen"],
    ["gh pr edit 12 --add-label bug", "gh pr edit"],
    ["gh pr ready 12", "gh pr ready"],
    ["gh issue create --title t --body b", "gh issue create"],
    ["gh issue comment 3 --body hi", "gh issue comment"],
    ["gh issue close 3", "gh issue close"],
    ["gh issue reopen 3", "gh issue reopen"],
    ["gh issue edit 3 --title t", "gh issue edit"],
    ["gh issue delete 3 --yes", "gh issue delete"],
    ["gh release create v1.0.0", "gh release create"],
    ["gh release upload v1.0.0 a.tgz", "gh release upload"],
    ["gh repo create o/new --private", "gh repo create"],
    ["gh repo archive o/r --yes", "gh repo archive"],
    ["gh run rerun 123 --failed", "gh run rerun"],
    ["gh run cancel 123", "gh run cancel"],
    ["gh workflow run ci.yml", "gh workflow run"],
    ["cd repo && gh  pr   comment 12 -b hi", "gh pr comment"],
    ["(cd repo; gh pr merge 12)", "gh pr merge"],
    ["GH_TOKEN=x gh issue close 3", "gh issue close"],
    ["sudo gh repo delete o/r --yes", "gh repo delete"],
    ["gh api -X POST repos/o/r/issues/1/comments -f body=hi", "gh api POST"],
    ["gh api -XDELETE repos/o/r/git/refs/heads/x", "gh api DELETE"],
    ["gh api --method PATCH repos/o/r/issues/1 -f state=closed", "gh api PATCH"],
    ["gh api --method=put repos/o/r/pulls/1/merge", "gh api PUT"],
    ["gh api repos/o/r/issues/1/comments -f body=hi", "gh api POST"],
    ["gh api repos/o/r/issues/1/labels -F labels[]=bug", "gh api POST"],
    ["gh api repos/o/r/issues --raw-field title=t", "gh api POST"],
    ["gh api repos/o/r/issues --input issue.json", "gh api POST"],
    ["gh api graphql -f query='mutation { addStar(input: {starrableId: \"x\"}) { clientMutationId } }'", "gh api graphql mutation"]
  ])("finds %j", (command, name) => {
    assert.strictEqual(ghWrite(command), name)
  })

  it.each([
    "gh pr view 12",
    "gh pr list --state open",
    "gh pr diff 12",
    "gh pr checks 12",
    "gh issue view 3 --comments",
    "gh release list",
    "gh release view v1.0.0",
    "gh repo view o/r",
    "gh run view 123 --log-failed",
    "gh workflow list",
    "gh api repos/o/r/pulls/1",
    "gh api -X GET search/issues -f q=is:open",
    "gh api --method HEAD repos/o/r",
    "gh api graphql -f query='query { viewer { login } }'",
    "gh pr comment --help",
    "gh api -h",
    "echo gh pr comment",
    "git commit -m 'gh pr create later'"
  ])("lets %j run", (command) => {
    assert.isUndefined(ghWrite(command))
  })
})
