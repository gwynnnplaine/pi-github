<div align="center">

<img src="https://raw.githubusercontent.com/gwynnnplaine/pi-github/main/assets/banner.png" alt="@gwynnnplaine/pi-github" width="100%">

[![License](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](./LICENSE)
[![Pi extension](https://img.shields.io/badge/pi-extension-111111?style=flat-square)](https://pi.dev)
[![npm](https://img.shields.io/npm/v/@gwynnnplaine/pi-github?style=flat-square&color=111111&logo=npm)](https://www.npmjs.com/package/@gwynnnplaine/pi-github)
[![GitHub](https://img.shields.io/badge/github-gwynnnplaine%2Fpi--github-111111?style=flat-square&logo=github)](https://github.com/gwynnnplaine/pi-github)

</div>

> Fork of the archived [maria-rcks/pi-github](https://github.com/maria-rcks/pi-github), continued under [@gwynnnplaine](https://github.com/gwynnnplaine).

**A simple, reliable GitHub tool for your agents.** Wraps the `gh` CLI you already have.

- **Markdown-formatted** output. LLMs read it far better than raw JSON.
- **Infers the repo** from `git remote origin`, so neither you nor the agent fusses with `owner`/`repo`.
- **Pages properly**: full pages, a total, and a cursor that never skips or repeats.
- **Handles pictures** — lists and downloads image attachments from issues and PRs.
- **Knows your branch**: PR actions default to the current branch's open PR.
- **Writes safely** through a separate `github_write` tool: merge and approve refuse if the PR moved since you read it.

Just tell Pi `review #1234` and it works.

## Install

```bash
pi install npm:@gwynnnplaine/pi-github
# or
pi install git:github.com/gwynnnplaine/pi-github
# or
pi install /absolute/path/to/pi-github
```

## Requires `gh`

- Install `gh` and put it on `PATH`.
- Authenticate once: `gh auth login`.
- Skip `owner`/`repo`. They're inferred from `git remote origin`.

## Use

Ask Pi in plain language. It routes to the `github` tool.

```
"review #1234"
"list open PRs"
"PR overview for 88 — files, reviews, checks"
"show the diff for src/index.ts in PR 88"
"read src/index.ts from main"
"search the repo for 'fetchThread'"
```

Pass `owner`/`repo` to target another repo; omit them to use the current one.

## Actions

Two tools: `github` reads, `github_write` changes things. Each takes an `action`. Keeping writes in their own tool lets you allow `github` freely and gate `github_write`.

### `github` (read)

| Action | Does | Scope |
|--------|------|-------|
| `format` | Thread → chronological markdown. Filters: `author`, `kind`, `since`, `until`, `contains` | issue / PR / discussion |
| `list_participants` | Everyone in the thread, with roles and entry counts | thread |
| `list_images` | Images in a thread, numbered | thread |
| `download_image` | Save one image by `imageId` and show it | thread |
| `list_issues` | Issues (never PRs). `state`, `query` with GitHub search qualifiers | repo |
| `list_prs` | PRs with draft and review state. `state`, `query`, `involvement` (`reviewing`, `authored`) | repo |
| `pr_overview` | State, mergeability, commits behind the base, auto-merge, unresolved threads, the full head SHA, latest review per reviewer, checks, largest files. Toggle with `includeFiles`/`includeReviews`/`includeChecks` | PR |
| `list_changes` | Changed files, numbered | PR |
| `get_change` | One file's diff by `changeId` | PR |
| `list_pr_commits` | Commits, oldest first | PR |
| `get_pr_commit` | One commit's message and diffs by `commitSha` (or prefix) | PR |
| `list_review_comments` | Review threads with their ids, resolved and outdated marks. Filters: `threadState`, `author`, `path`, `since`, `until` | PR |
| `list_pr_checks` | Check runs, failures first | PR |
| `get_check_log` | Each failing check's log (GitHub Actions), up to its last error line, without colour codes or post-job cleanup. `check`, `tailLines` | PR |
| `watch_checks` | Watches CI in the background and returns at once; when no check is running, a message wakes the agent with the verdict and each failed log. See [Watching CI](#watching-ci) | PR |
| `read_file` | Numbered lines. `startLine`, `endLine`, `ref` | repo |
| `list_directory` | Directory entries. `path`, `ref` | repo |
| `glob_files` | Paths matching `filePattern` (`src/**/*.ts`, `**/*.{md,mdx}`). `ref` | repo |
| `search_code` | GitHub code search with matching fragments. `query`, `path` | repo |
| `search_commits` | Commit search. `query`, `author`, `since`, `until` | repo |

### `github_write`

| Action | Does |
|--------|------|
| `create_pr` | Open a PR from `head` (default: the current branch, already pushed) into `base`, with `title`, `body`, `draft`, `addLabels`, `reviewers`. Returns the open PR if there is one |
| `update_pr` | `title`, `body`, `state` (close/reopen), `ready` (or back to draft), `addLabels`, `removeLabels`, `reviewers` |
| `merge_pr` | Merge with `method`, or `auto` to merge once checks pass. Needs `expectedHeadSha` |
| `review_pr` | `verdict` (approve, request_changes, comment), `body`, line `comments`. Approving needs `expectedHeadSha` |
| `rerun_checks` | Re-run the failing checks, or one named `check` |
| `comment` | Comment on an issue, PR or discussion |
| `reply_thread` | Reply to a review thread by `threadId`, and/or `resolved` to resolve or reopen it |
| `create_issue` | `title`, `body`, `addLabels`, `assignees` |
| `update_issue` | `title`, `body`, `state`, `addLabels`, `removeLabels`, `assignees` |

`expectedHeadSha` is the head SHA `pr_overview` printed. If someone pushed since, merge and approve refuse and name the new SHA, so nothing is approved or merged unread. A failed write says whether GitHub refused it (nothing changed) or the outcome is unknown (read it back before retrying); a write with several steps that stops part-way is a tool error listing what was applied, what failed and what was not tried, so only the missing part is retried.


## Watching CI

`github watch_checks` starts a background watch of a PR's checks and returns at once, so the agent can keep working or end its turn. When no check is running, a message reports the verdict (passed, failed, no checks started, timed out, or the PR was merged or closed) and starts a turn, with each failed GitHub Actions log.

- **Woken by GitHub events when the account has them.** The watch listens with `gh event listen` (gh 2.105 or later, Event Streams preview) for check suites, pushes and the PR closing, and reads the checks after each event. Accounts without Event Streams get `HTTP 403`; every watch then polls every 30 s, backing off when reads fail. Either way the verdict comes from reading the checks, never from an event.
- **After a push,** "no checks" counts only once 3 minutes have passed on that head, since GitHub registers checks a moment late. A watch stops after 60 minutes, naming the checks still running.
- **At most 5 watches run at once.** They stop when Pi exits and resume when the session is reopened.
- **Bash commands that wait on CI in the foreground** (`gh pr checks --watch`, `gh run watch`, `gh event listen`) are blocked with a pointer to `watch_checks`.

## Paging

Every list returns exactly `perPage` items (default 20, max 100) until the last page, says how many there are in total, and ends with the `cursor` for the next page. A cursor only works for the same call with the same filters, so a page is never skipped or repeated. Replies stay under Pi's 50 KB output limit by moving whole items to the next page.

## Params

- `owner`, `repo`: optional; read from `git remote origin` (in a fork, the fork).
- `id`: issue, PR or discussion number. `entity` (`issue | pr | discussion`) is detected when left out. PR actions default to the current branch's open PR.
- `perPage`, `cursor`: paging for every list.

Errors name the action, the repository and what to do next: a PR-only action on an issue points at `format`, a missing image or change lists the ids that exist, and a `gh` failure shows gh's own message.

## Development

Built on [Effect](https://effect.website) 4 and `@earendil-works/pi-schema`. Each action lives in its own folder under `src/actions`; `src/actions/registry.ts` maps every action name to one, so a missing action fails the build. Effect loads on the first tool call, not at Pi startup.

```bash
pnpm install
pnpm check   # types, lint, tests
```

## Release

Bump `version` in `package.json`, move the `## Unreleased` notes in `CHANGELOG.md` under `## [x.y.z] - date`, then push a signed tag:

```bash
git tag -m "vX.Y.Z" vX.Y.Z && git push origin vX.Y.Z
```

The release workflow checks the tag matches `package.json`, runs `pnpm check`, publishes to npm and creates the GitHub release with those notes.

## Links

- Repository: https://github.com/gwynnnplaine/pi-github
- Issues: https://github.com/gwynnnplaine/pi-github/issues
