import { assert, describe, it } from "@effect/vitest"
import { blockedWait } from "../src/watch/guard.ts"

describe("blockedWait", () => {
  it.each(["gh pr checks --watch", "gh pr checks 12 --watch --fail-fast", "cd x && gh run watch 123 --exit-status", "gh event listen --resource u"])("blocks %j", (command) => {
    assert.include(blockedWait(command), "github watch_checks")
  })

  it.each(["gh pr checks 12", "gh pr checks 12 --json bucket", "gh run view 1 --log-failed", "echo gh pr checks; ls --watch", "git log", "gh event listen --help", "gh run watch -h", "gh pr checks --watch --help"])("lets %j run", (command) => {
    assert.isUndefined(blockedWait(command))
  })
})
