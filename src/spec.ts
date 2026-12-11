import { arr, bool, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema"
import { defineSpec } from "./effect/manifest.ts"

/** The most items one list page returns: GitHub's own page limit. */
export const MAX_PER_PAGE = 100

/** Items per page when the call names none. */
export const DEFAULT_PER_PAGE = 20

/** Every action, one folder each under src/actions. */
export const ACTION_NAMES = [
  "format",
  "list_participants",
  "list_images",
  "download_image",
  "list_issues",
  "list_prs",
  "pr_overview",
  "list_changes",
  "get_change",
  "list_pr_commits",
  "get_pr_commit",
  "list_review_comments",
  "list_pr_checks",
  "get_check_log",
  "watch_checks",
  "read_file",
  "list_directory",
  "glob_files",
  "search_code",
  "search_commits"
] as const

export type ActionName = (typeof ACTION_NAMES)[number]

/** Every github_write action, one folder each under src/writes. */
export const WRITE_ACTION_NAMES = [
  "create_pr",
  "update_pr",
  "merge_pr",
  "review_pr",
  "rerun_checks",
  "comment",
  "reply_thread",
  "create_issue",
  "update_issue"
] as const

export type WriteActionName = (typeof WRITE_ACTION_NAMES)[number]

/** A name either tool answers to; errors name the one that failed. */
export type AnyActionName = ActionName | WriteActionName

/** The kinds of entry a thread holds, as `format` and its `kind` filter name them. */
export const ENTRY_KINDS = [
  "issue",
  "pull_request",
  "discussion",
  "issue_comment",
  "review",
  "review_comment",
  "discussion_comment",
  "discussion_reply"
] as const

export type EntryKind = (typeof ENTRY_KINDS)[number]

/**
 * One flat object, not a union of per-action objects: a tool's input schema
 * must be a JSON object at the top level. Each action parses what it needs.
 */
export const GITHUB_PARAMS = obj({
  action: oneOf(ACTION_NAMES, {
    description: [
      "Threads (id): format reads an issue, PR or discussion as chronological markdown; list_participants; list_images and download_image.",
      "Lists: list_issues, list_prs (GitHub search; never mixes PRs into issues).",
      "PRs (id, default: the current branch's open PR): pr_overview; list_changes and get_change (one file's diff); list_pr_commits and get_pr_commit; list_review_comments; list_pr_checks (check runs and commit statuses, failures first); get_check_log (the tail of failing checks' logs); watch_checks (wait for CI in the background: a message reports the result).",
      "Code: read_file, list_directory, glob_files, search_code, search_commits.",
      "Every list returns exactly perPage items until the last page, names its total, and prints a cursor for the next page."
    ].join(" ")
  }),
  owner: opt(str({ minLength: 1, description: "Repository owner or org. Defaults to the working directory's git remote origin." })),
  repo: opt(str({ minLength: 1, description: "Repository name. Pass with owner, or leave both out." })),
  id: opt(int({ minimum: 1, description: "Issue, PR or discussion number. Thread actions need it; PR actions default to the current branch's open PR." })),
  entity: opt(oneOf(["issue", "pr", "discussion"], { description: "What id is. Detected when left out." })),
  state: opt(oneOf(["open", "closed", "all"], { description: "list_issues, list_prs: which to list. Default open." })),
  query: opt(str({
    minLength: 1,
    description:
      "list_issues, list_prs: GitHub search qualifiers and words (`label:bug author:octocat`, `review-requested:@me`, `is:draft`); the tool sets repo:, is: and sort:. search_code, search_commits: the search."
  })),
  involvement: opt(oneOf(["all", "reviewing", "authored"], { description: "list_prs: reviewing (review requested from you) or authored (by you). Default all." })),
  perPage: opt(int({ minimum: 1, maximum: MAX_PER_PAGE, description: `Items per page for any list. Default ${DEFAULT_PER_PAGE}.` })),
  cursor: opt(str({
    minLength: 1,
    description: "The cursor a previous reply printed, for its next page. Only valid for the same call with the same filters."
  })),
  imageId: opt(int({ minimum: 1, description: "download_image: the image number list_images or format printed." })),
  changeId: opt(int({ minimum: 1, description: "get_change: the change number list_changes printed." })),
  commitSha: opt(str({ minLength: 4, description: "get_pr_commit: a commit SHA or its prefix from list_pr_commits." })),
  tmpDir: opt(str({ minLength: 1, description: "download_image: directory to save into. Default /tmp." })),
  path: opt(str({
    description:
      "read_file, list_directory: the path (\"\" or omitted lists the root). search_code: limit to this path. list_review_comments: only this file."
  })),
  ref: opt(str({ minLength: 1, description: "read_file, list_directory, glob_files: branch, tag or SHA. Default: the default branch." })),
  startLine: opt(int({ minimum: 1, description: "read_file: first line, 1-based. Default 1." })),
  endLine: opt(int({ minimum: 1, description: "read_file: last line, inclusive. Default: as far as fits in the reply." })),
  includeFiles: opt(bool({ description: "pr_overview: list changed files. Default true." })),
  includeReviews: opt(bool({ description: "pr_overview: count reviews by state. Default true." })),
  includeChecks: opt(bool({ description: "pr_overview: summarise check runs and commit statuses. Default true." })),
  author: opt(str({ minLength: 1, description: "format, list_review_comments: only this login. search_commits: commits by this author." })),
  kind: opt(oneOf(ENTRY_KINDS, { description: "format: only entries of this kind." })),
  since: opt(str({ minLength: 1, description: "format, list_review_comments, search_commits: from this ISO date or time." })),
  until: opt(str({ minLength: 1, description: "format, list_review_comments, search_commits: up to this ISO date or time." })),
  contains: opt(str({ minLength: 1, description: "format: only entries whose body contains this, ignoring case." })),
  threadState: opt(oneOf(["unresolved", "resolved", "all"], { description: "list_review_comments: which review threads. Default all." })),
  check: opt(str({ minLength: 1, description: "get_check_log: one check by name. Default: every failing check." })),
  tailLines: opt(int({ minimum: 1, maximum: 2000, description: "get_check_log: lines from the end of each log. Default 200." })),
  filePattern: opt(str({ minLength: 1, description: "glob_files: a glob such as `src/**/*.ts` or `**/*.{md,mdx}`." }))
})

export type GithubParams = Static<typeof GITHUB_PARAMS>

const names = (description: string) => arr(str({ minLength: 1 }), { minItems: 1, maxItems: 25, description })

/** The github_write tool's params; one flat object like GITHUB_PARAMS, parsed per action. */
export const GITHUB_WRITE_PARAMS = obj({
  action: oneOf(WRITE_ACTION_NAMES, {
    description: [
      "PRs (id, default: the current branch's open PR): create_pr (from head, default the current branch, already pushed); update_pr; merge_pr and review_pr (approve) need expectedHeadSha from pr_overview and refuse if the head moved; merge_pr uses an allowed method and joins the merge queue where the branch has one; rerun_checks.",
      "Conversation: comment (on an issue or PR by id); reply_thread (reply to or resolve a review thread by threadId from list_review_comments).",
      "Issues: create_issue; update_issue."
    ].join(" ")
  }),
  owner: opt(str({ minLength: 1, description: "Repository owner or org. Defaults to the working directory's git remote origin." })),
  repo: opt(str({ minLength: 1, description: "Repository name. Pass with owner, or leave both out." })),
  id: opt(int({ minimum: 1, description: "Issue or PR number. PR actions default to the current branch's open PR; comment and update_issue need it." })),
  title: opt(str({ minLength: 1, description: "create_pr, create_issue: required. update_pr, update_issue: the new title." })),
  body: opt(str({ description: "create_pr, create_issue, update_pr, update_issue: markdown body. comment, reply_thread: the text. review_pr: the review summary." })),
  base: opt(str({ minLength: 1, description: "create_pr: branch to merge into. Default: the repository's default branch." })),
  head: opt(str({ minLength: 1, description: "create_pr: the pushed branch, or owner:branch from a fork. Default: the current branch." })),
  draft: opt(bool({ description: "create_pr: open as a draft. Default false." })),
  ready: opt(bool({ description: "update_pr: true marks a draft ready for review, false turns it back into a draft." })),
  state: opt(oneOf(["open", "closed"], { description: "update_pr, update_issue: close or reopen." })),
  addLabels: opt(names("create_pr, create_issue, update_pr, update_issue: labels to add.")),
  removeLabels: opt(names("update_pr, update_issue: labels to remove.")),
  reviewers: opt(names("create_pr, update_pr: logins to request review from, or org/team for a team.")),
  assignees: opt(names("create_issue, update_issue: logins to assign.")),
  threadId: opt(str({ minLength: 1, description: "reply_thread: the review thread id list_review_comments printed." })),
  resolved: opt(bool({ description: "reply_thread: true resolves the thread, false reopens it." })),
  verdict: opt(oneOf(["approve", "request_changes", "comment"], { description: "review_pr: required." })),
  comments: opt(arr(obj({
    path: str({ minLength: 1 }),
    line: int({ minimum: 1, description: "Line in the file. On side old, the base's line number." }),
    startLine: opt(int({ minimum: 1, description: "First line of a multi-line comment." })),
    side: opt(oneOf(["new", "old"], { description: "Default new; old for removed lines." })),
    body: str({ minLength: 1 })
  }), { maxItems: 50, description: "review_pr: line comments on the diff." })),
  expectedHeadSha: opt(str({ minLength: 7, description: "merge_pr, review_pr approve: the head SHA you read (pr_overview prints it). Refused if the PR moved since." })),
  method: opt(oneOf(["merge", "squash", "rebase"], { description: "merge_pr: must be one the repository and the base branch's rules allow (pr_overview lists them). Default: GitHub's suggested method, else the first allowed. Ignored on a branch with a merge queue." })),
  auto: opt(bool({ description: "merge_pr: enable auto-merge, so GitHub merges once required checks and reviews pass." })),
  check: opt(str({ minLength: 1, description: "rerun_checks: one check by name. Default: every failing check. Commit statuses cannot be re-run here; the reply links to where they can." }))
})

export type WriteParams = Static<typeof GITHUB_WRITE_PARAMS>

export const spec = defineSpec({
  name: "github",
  events: { session_start: "detached", tool_call: "awaited" },
  commands: {},
  tools: {
    github: {
      label: "GitHub",
      description:
        "Read GitHub through the gh CLI: issues, pull requests and discussions as chronological markdown with image ids, PR diffs per file, commits, review comments and checks, repository files, globs and code or commit search. Every list pages with a cursor and names its total.",
      promptSnippet: "Read GitHub issues, PRs, discussions, diffs, checks and code through the gh CLI, page by page.",
      promptGuidelines: [
        "Use github, not gh pr view, gh pr checks, gh pr diff, gh issue view or gh api, to read issues, PRs, checks, CI logs and repository files; use gh only when the user asks for it.",
        "Use github with the cursor from the previous reply to page any list; stop when the reply says it is the last page.",
        "After pushing to a branch with a PR, call github watch_checks and carry on or end your turn: never wait for CI with gh pr checks --watch, gh run watch, sleep or repeated github calls.",
        "Use github list_changes then get_change to read a PR's diff one file at a time, rather than fetching the whole PR."
      ],
      annotations: { readOnlyHint: true },
      parameters: GITHUB_PARAMS
    },
    github_write: {
      label: "GitHub write",
      description:
        "Change GitHub through the gh CLI: create, update, review, merge and re-run checks on pull requests; comment on issues and PRs; reply to and resolve review threads; create and update issues. Every change names what it did and links to it.",
      promptSnippet: "Create, update, review and merge PRs, comment, resolve review threads, and file or update issues.",
      promptGuidelines: [
        "Use github_write, not gh pr create, gh pr merge, gh pr review, gh issue create or gh api, to change PRs and issues; use gh only when the user asks for it.",
        "Before github_write merge_pr or review_pr approve, read the PR with github pr_overview and pass its head SHA as expectedHeadSha; for merge_pr, pick a method from the allowed ones it lists, or leave method out for the default."
      ],
      annotations: { destructiveHint: true },
      parameters: GITHUB_WRITE_PARAMS
    }
  }
})
