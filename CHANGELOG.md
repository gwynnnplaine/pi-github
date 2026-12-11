# Changelog

## [0.7.0] - 2026-12-11

- New `writes` setting (`"pi-github": { "writes": "allow" | "confirm" | "off" }` in Pi's global or project settings, the project's winning) ([#2](https://github.com/gwynnnplaine/pi-github/issues/2)). `allow`, the default, keeps today's behavior. `confirm` shows each `github_write` call as it will happen and runs it only on approval; without a UI it refuses. The dialog shows what was read from GitHub, such as `Squash-merge o/r#12 at a1b2c3d into main`, then that GitHub deletes the branch, or the checks to re-run, followed by the text the call sends. A call GitHub would refuse (a draft, a moved head, a method the rules forbid) fails before the dialog, and one with nothing to do (no failing checks, a PR already open) answers without asking. `off` does not register `github_write`. An unknown value counts as `confirm`, with a warning. Pi reads the setting at startup and on `/reload`.
- In `confirm` and `off`, bash `gh` commands that change GitHub (`gh pr create|merge|comment|review|close|reopen|edit|ready`, `gh issue create|comment|close|reopen|edit|delete`, `gh release create|edit|delete|delete-asset|upload`, `gh repo create|delete|edit|rename|archive`, `gh run rerun|cancel`, `gh workflow run`, and `gh api` with a writing method, fields or input, or a GraphQL mutation) ask first or are blocked.
- `github` carries the `readOnlyHint` annotation and `github_write` `destructiveHint`, for permission extensions.
- `list_review_comments` and `format` show a multi-line review comment's whole range (`src/a.ts:89-95`), not only its last line. An outdated comment keeps its place, from the lines it was written on (`src/a.ts:89-95 (original)`), where it used to show only the file. A comment on the old side of the diff is marked `(old side)`, as `review_pr` names it.

## [0.6.1] - 2026-12-09

- Commit statuses (the Statuses API) count as checks next to check runs ([#1](https://github.com/gwynnnplaine/pi-github/issues/1)). `pr_overview`, `list_pr_checks`, `get_check_log` and `watch_checks` used to miss them, so a PR blocked by a failing status could look green. A status shows as `commit status: <state>` with its description and link; `failure` and `error` count as failed, `pending` as running.
- `get_check_log` says a status keeps no log on GitHub and links to it. `rerun_checks` re-runs the failing check runs and names each failing status with the link to re-run it where it was set; asked for a status by name, it refuses and changes nothing.
- `watch_checks` checks every 30 s while a status is pending, since GitHub sends no event when one changes.
- The bash guard lets `--help` through: `gh event listen --help` is no longer blocked.

## [0.6.0] - 2026-12-08

- `merge_pr` checks the method against what the repository allows and what the base branch's rules allow (allowed methods, linear history), so a repo that allows only squash is no longer sent a merge commit. Without `method` it uses GitHub's suggested method, else the first allowed one. These settings are now read through GraphQL, which shows them to anyone who can read the repo; the REST API shows them to admins only, which made the default wrong on other people's repos.
- `merge_pr` adds the PR to the merge queue on a branch that has one, refuses a draft (pointing at `update_pr ready`), refuses `auto` when the repo turns auto-merge off, and says when GitHub deletes the head branch after the merge.
- `pr_overview` shows the allowed merge methods, the default, whether the branch has a merge queue, whether auto-merge is allowed and whether the head branch is deleted after the merge.

## [0.5.0] - 2026-12-08

- New `github_write` tool: `create_pr`, `update_pr`, `merge_pr`, `review_pr`, `rerun_checks`, `comment`, `reply_thread`, `create_issue`, `update_issue`. Merge and approve need `expectedHeadSha` and refuse if the PR moved. A failed write says whether GitHub refused it or the outcome is unknown. A write of several requests that stops part-way fails as a Pi tool error naming what was applied, what failed and what was not tried, plus the read that shows the current state.
- PR actions default to the current branch's open PR when `id` is left out.
- `pr_overview` shows mergeability, commits behind the base, auto-merge, unresolved review threads and the full head SHA.
- `list_review_comments` lists review threads with their ids and resolved/outdated marks; `threadState` filters them.
- New `get_check_log`: each failing GitHub Actions check's log, ending at its last `##[error]` line, with colour codes and post-job cleanup left out.
- `list_prs` takes `involvement` (`reviewing`, `authored`).
- A failed request shows GitHub's own reason (such as "Can not approve your own pull request"), not only the HTTP status.
- Both tools tell the agent to use them instead of running `gh` directly.
- New `watch_checks`: watches a PR's CI in the background and messages the agent with the verdict and failed logs when no check is running. It is woken by GitHub events (`gh event listen`) when the account has Event Streams and polls every 30 s otherwise; watches resume when the session is reopened. Bash commands that wait on CI in the foreground are blocked with a pointer to it.
- CI runs on Node 26, with every action pinned to a commit SHA and kept current by Dependabot.

## [0.4.1] - 2026-12-07

- First release published from GitHub Actions with npm trusted publishing and provenance; the code is the same as 0.4.0.
- CI actions moved to their Node 24 versions (checkout v7, setup-node v7, pnpm/action-setup v6).

## [0.4.0] - 2026-12-07

- Rebuilt on Effect 4 and `@earendil-works/pi-schema` (no typebox). Effect loads on the first tool call, not at Pi startup.
- `list_issues` and `list_prs` page through GitHub's GraphQL search: exactly `perPage` results until the last page, the total in every reply, and an opaque cursor bound to its search. `list_issues` no longer mixes in pull requests and comes back short.
- `query` takes GitHub search qualifiers (`label:bug`, `review-requested:@me`, `is:draft`); `state` picks open, closed or all.
- gh failures show gh's own error and a way forward, not "Unexpected end of JSON input"; failures are Pi tool errors, and Pi's abort stops gh.
- Replies stay under Pi's 50 KB limit by moving whole items to the next page.
- All 18 actions are back, one folder each under `src/actions`. Every list (thread entries, participants, images, changes, commits, review comments, checks, directories, globs, code and commit search) pages with the same cursor model.
- Discussion threads read every comment and reply page, not the first 100 replies.
- PR-only actions on an issue or discussion say so and point at `format`; a missing image, change or commit names the ids that exist.
- Breaking: the `number` alias for `id` is gone, and so are `glob_files`'s `offset`/`limit` and the `page` param; every list takes `perPage` and `cursor`.
- The repository still comes from `git remote origin`, so in a fork it is the fork, not the upstream `gh repo set-default` points at.
- Releases: pushing a `v*` tag checks it against `package.json`, takes the notes from this file, runs `pnpm check`, publishes to npm and creates the GitHub release.
- `read_file` numbers lines and names the next `startLine` when cut; `pr_overview` lists failed checks with their links.
