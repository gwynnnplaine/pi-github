import { bool, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema"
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
  "read_file",
  "list_directory",
  "glob_files",
  "search_code",
  "search_commits"
] as const

export type ActionName = (typeof ACTION_NAMES)[number]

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
      "PRs (id): pr_overview; list_changes and get_change (one file's diff); list_pr_commits and get_pr_commit; list_review_comments; list_pr_checks (failures first).",
      "Code: read_file, list_directory, glob_files, search_code, search_commits.",
      "Every list returns exactly perPage items until the last page, names its total, and prints a cursor for the next page."
    ].join(" ")
  }),
  owner: opt(str({ minLength: 1, description: "Repository owner or org. Defaults to the working directory's git remote origin." })),
  repo: opt(str({ minLength: 1, description: "Repository name. Pass with owner, or leave both out." })),
  id: opt(int({ minimum: 1, description: "Issue, PR or discussion number, for thread and PR actions." })),
  entity: opt(oneOf(["issue", "pr", "discussion"], { description: "What id is. Detected when left out." })),
  state: opt(oneOf(["open", "closed", "all"], { description: "list_issues, list_prs: which to list. Default open." })),
  query: opt(str({
    minLength: 1,
    description:
      "list_issues, list_prs: GitHub search qualifiers and words (`label:bug author:octocat`, `review-requested:@me`, `is:draft`); the tool sets repo:, is: and sort:. search_code, search_commits: the search."
  })),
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
  includeChecks: opt(bool({ description: "pr_overview: summarise check runs. Default true." })),
  author: opt(str({ minLength: 1, description: "format, list_review_comments: only this login. search_commits: commits by this author." })),
  kind: opt(oneOf(ENTRY_KINDS, { description: "format: only entries of this kind." })),
  since: opt(str({ minLength: 1, description: "format, list_review_comments, search_commits: from this ISO date or time." })),
  until: opt(str({ minLength: 1, description: "format, list_review_comments, search_commits: up to this ISO date or time." })),
  contains: opt(str({ minLength: 1, description: "format: only entries whose body contains this, ignoring case." })),
  filePattern: opt(str({ minLength: 1, description: "glob_files: a glob such as `src/**/*.ts` or `**/*.{md,mdx}`." }))
})

export type GithubParams = Static<typeof GITHUB_PARAMS>

export const spec = defineSpec({
  name: "github",
  events: {},
  commands: {},
  tools: {
    github: {
      label: "GitHub",
      description:
        "Read GitHub through the gh CLI: issues, pull requests and discussions as chronological markdown with image ids, PR diffs per file, commits, review comments and checks, repository files, globs and code or commit search. Every list pages with a cursor and names its total.",
      promptSnippet: "Read GitHub issues, PRs, discussions, diffs, checks and code through the gh CLI, page by page.",
      promptGuidelines: [
        "Use github with the cursor from the previous reply to page any list; stop when the reply says it is the last page.",
        "Use github list_changes then get_change to read a PR's diff one file at a time, rather than fetching the whole PR."
      ],
      parameters: GITHUB_PARAMS
    }
  }
})
