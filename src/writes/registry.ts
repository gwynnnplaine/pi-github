/** Every github_write action by name. A name in WRITE_ACTION_NAMES without a folder here is a compile error. */
import type { Runnable } from "../actions/action.ts"
import type { WriteActionName, WriteParams } from "../spec.ts"
import create_pr from "./create_pr/index.ts"
import update_pr from "./update_pr/index.ts"
import merge_pr from "./merge_pr/index.ts"
import review_pr from "./review_pr/index.ts"
import rerun_checks from "./rerun_checks/index.ts"
import comment from "./comment/index.ts"
import reply_thread from "./reply_thread/index.ts"
import create_issue from "./create_issue/index.ts"
import update_issue from "./update_issue/index.ts"

export const WRITES: { readonly [A in WriteActionName]: Runnable<WriteParams> } = {
  create_pr,
  update_pr,
  merge_pr,
  review_pr,
  rerun_checks,
  comment,
  reply_thread,
  create_issue,
  update_issue
}
