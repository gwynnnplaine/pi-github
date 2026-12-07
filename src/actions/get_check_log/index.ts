/** get_check_log: not built yet. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"

import { defineAction, InvalidRequest } from "../action.ts"

export default defineAction<undefined>({
  parse: () => Result.succeed(undefined),
  run: (_, call) => Effect.fail(new InvalidRequest({ action: call.action, reason: "not built yet" }))
})
