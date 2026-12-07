/** rerun_checks: not built yet. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import type { WriteParams } from "../../spec.ts"
import { defineAction, InvalidRequest } from "../../actions/action.ts"

export default defineAction<undefined, WriteParams>({
  parse: () => Result.succeed(undefined),
  run: (_, call) => Effect.fail(new InvalidRequest({ action: call.action, reason: "not built yet" }))
})
