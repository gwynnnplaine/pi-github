/** Every action by name. A name in ACTION_NAMES without a folder here is a compile error. */
import type { ActionName } from "../spec.ts"
import type { Runnable } from "./action.ts"
import download_image from "./download_image/index.ts"
import format from "./format/index.ts"
import get_change from "./get_change/index.ts"
import get_check_log from "./get_check_log/index.ts"
import watch_checks from "./watch_checks/index.ts"
import get_pr_commit from "./get_pr_commit/index.ts"
import glob_files from "./glob_files/index.ts"
import list_changes from "./list_changes/index.ts"
import list_directory from "./list_directory/index.ts"
import list_images from "./list_images/index.ts"
import list_issues from "./list_issues/index.ts"
import list_participants from "./list_participants/index.ts"
import list_pr_checks from "./list_pr_checks/index.ts"
import list_pr_commits from "./list_pr_commits/index.ts"
import list_prs from "./list_prs/index.ts"
import list_review_comments from "./list_review_comments/index.ts"
import pr_overview from "./pr_overview/index.ts"
import read_file from "./read_file/index.ts"
import search_code from "./search_code/index.ts"
import search_commits from "./search_commits/index.ts"

export const ACTIONS: { readonly [A in ActionName]: Runnable } = {
  format,
  list_participants,
  list_images,
  download_image,
  list_issues,
  list_prs,
  pr_overview,
  list_changes,
  get_change,
  list_pr_commits,
  get_pr_commit,
  list_review_comments,
  list_pr_checks,
  get_check_log,
  watch_checks,
  read_file,
  list_directory,
  glob_files,
  search_code,
  search_commits
}
