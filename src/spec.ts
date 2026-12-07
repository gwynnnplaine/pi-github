import { int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema"
import { defineSpec } from "./effect/manifest.ts"

/** The most items one list page returns: GitHub's own page limit. */
export const MAX_PER_PAGE = 100

/** Items per page when the call names none. */
export const DEFAULT_PER_PAGE = 20

/**
 * One flat object, not a union of per-action objects: a tool's input schema
 * must be a JSON object at the top level. core.ts parses it into a `Request`.
 */
export const GITHUB_PARAMS = obj({
  action: oneOf(["list_issues", "list_prs"], {
    description:
      "list_issues: issues only, never pull requests. list_prs: pull requests. Both return exactly perPage items until the last page, the total, and a cursor for the next page."
  }),
  owner: opt(str({
    minLength: 1,
    description: "Repository owner or org. Defaults to the repository of the working directory (its git remote)."
  })),
  repo: opt(str({ minLength: 1, description: "Repository name. Pass with owner, or leave both out." })),
  state: opt(oneOf(["open", "closed", "all"], { description: "list_issues, list_prs: which to list. Default open." })),
  query: opt(str({
    minLength: 1,
    description:
      "list_issues, list_prs: extra GitHub search qualifiers and words, e.g. `label:bug author:octocat crash` or `review-requested:@me`. Do not repeat repo:, is: or sort:; the tool sets them."
  })),
  perPage: opt(int({
    minimum: 1,
    maximum: MAX_PER_PAGE,
    description: `list_issues, list_prs: items per page. Default ${DEFAULT_PER_PAGE}.`
  })),
  cursor: opt(str({
    minLength: 1,
    description:
      "list_issues, list_prs: the cursor a previous reply printed, to get its next page. Only valid with the same action, repository, state and query."
  }))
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
        "Read GitHub through the gh CLI: list a repository's issues or pull requests, filtered with GitHub search qualifiers, one page at a time. Each reply gives the total and a cursor for the next page.",
      promptSnippet: "List GitHub issues and pull requests with filters, page by page, through the gh CLI.",
      promptGuidelines: [
        "Use github list_issues or list_prs with the cursor from the previous reply to page; stop when the reply says it is the last page."
      ],
      parameters: GITHUB_PARAMS
    }
  }
})
