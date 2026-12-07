import { assert, describe, it } from "@effect/vitest"
import { githubReasonOf } from "../src/github/gh.ts"

describe("githubReasonOf", () => {
  it("reads the reasons GitHub put in a REST error body", () => {
    const body = `{"message":"Unprocessable Entity","errors":["Review Can not approve your own pull request"],"status":"422"}`
    assert.strictEqual(githubReasonOf(body), "Review Can not approve your own pull request")
  })

  it("reads object errors and falls back to the message", () => {
    assert.strictEqual(
      githubReasonOf(`{"message":"Validation Failed","errors":[{"resource":"Issue","code":"invalid","field":"assignees"},{"message":"head is invalid"}]}`),
      "Issue assignees invalid; head is invalid"
    )
    assert.strictEqual(githubReasonOf(`{"message":"Pull Request is not mergeable"}`), "Pull Request is not mergeable")
  })

  it("answers undefined for output that is not a GitHub error", () => {
    assert.isUndefined(githubReasonOf(""))
    assert.isUndefined(githubReasonOf("not json"))
    assert.isUndefined(githubReasonOf(`{"number":3}`))
  })
})
