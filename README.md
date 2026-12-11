<div align="center">

<img src="https://raw.githubusercontent.com/gwynnnplaine/pi-github/main/assets/banner.png" alt="@gwynnnplaine/pi-github" width="100%">

[![License](https://img.shields.io/badge/license-MIT-111111?style=flat-square)](./LICENSE)
[![Pi extension](https://img.shields.io/badge/pi-extension-111111?style=flat-square)](https://pi.dev)
[![npm](https://img.shields.io/npm/v/@gwynnnplaine/pi-github?style=flat-square&color=111111&logo=npm)](https://www.npmjs.com/package/@gwynnnplaine/pi-github)
[![GitHub](https://img.shields.io/badge/github-gwynnnplaine%2Fpi--github-111111?style=flat-square&logo=github)](https://github.com/gwynnnplaine/pi-github)

</div>

GitHub tools for [Pi](https://pi.dev). They run the `gh` CLI you already have, and reply in markdown.

There are two tools:

- `github` reads: issues, PRs, diffs, reviews, checks, files, search.
- `github_write` changes things: opens, updates, reviews and merges PRs, comments, re-runs checks.

Writes have their own tool, so you can allow `github` freely and ask before every `github_write`. The [`writes` setting](#asking-before-writes) does the asking, or turns writes off.

You don't pass the repository. It is read from `git remote origin` (in a fork, the fork). PR actions use the current branch's open PR when you don't give a number.

## Install

```bash
pi install npm:@gwynnnplaine/pi-github
```

You need `gh` on your `PATH`, logged in once with `gh auth login`.

Then ask Pi in plain words: "review #1234", "why is CI failing on my PR", "open a PR for this branch".

## `github`: reading

Each call takes an `action`. Lists come a page at a time (see [Paging](#paging)).

**Issues, PRs and discussions**

| Action | What it does |
|--------|--------------|
| `format` | The whole thread, oldest first. Filter by `author`, `kind`, `since`, `until`, `contains`. |
| `list_participants` | Who took part, their role, how many times they wrote. |
| `list_issues` | Issues (not PRs). `state`, and `query` takes GitHub search syntax. |
| `list_prs` | PRs with draft and review state. `state`, `query`, `involvement` (`reviewing`, `authored`). |
| `list_images` | The images in a thread, numbered. |
| `download_image` | Saves one image by `imageId` and shows it to the agent. |

**One PR**

| Action | What it does |
|--------|--------------|
| `pr_overview` | The summary to start from: state, mergeability, commits behind the base, how it can be merged (allowed methods, the default, merge queue), auto-merge, unresolved threads, latest review per reviewer, checks, biggest files, and the head commit SHA. |
| `list_changes` | Changed files, numbered. |
| `get_change` | One file's diff, by its number from `list_changes`. |
| `list_pr_commits` | Commits, oldest first. |
| `get_pr_commit` | One commit's message and diff. |
| `list_review_comments` | Review threads with their ids, and whether each is resolved or outdated. |
| `list_pr_checks` | CI checks, failures first: check runs and commit statuses (the older Statuses API some services still use). |
| `get_check_log` | The log of each failing GitHub Actions check, cut to end at its last error. |
| `watch_checks` | Waits for CI in the background. See [Watching CI](#watching-ci). |

**Code**

| Action | What it does |
|--------|--------------|
| `read_file` | A file with line numbers, at any `ref`. |
| `list_directory` | A folder's contents. |
| `glob_files` | Paths matching a pattern such as `src/**/*.ts`. |
| `search_code` | GitHub code search, with the matching lines. |
| `search_commits` | Commit search by text, `author` and date. |

## `github_write`: changing things

| Action | What it does |
|--------|--------------|
| `create_pr` | Opens a PR from the current branch (it must be pushed). Can add labels and reviewers. If the branch already has an open PR, returns that one. |
| `update_pr` | Changes title or body, closes or reopens, marks ready or draft, adds or removes labels, requests reviewers. |
| `merge_pr` | Merges now, or turns on auto-merge with `auto`. Uses only a method the repo and the base branch's rules allow; without `method` it takes GitHub's suggested one. On a branch with a merge queue it adds the PR to the queue. |
| `review_pr` | Approves, requests changes or comments, with optional comments on lines. |
| `rerun_checks` | Re-runs the failed checks, or one named check. A commit status can only be re-run by the service that set it, so the reply links to it. |
| `comment` | Comments on an issue, PR or discussion. |
| `reply_thread` | Replies to a review thread, and can resolve or reopen it. |
| `create_issue` | Opens an issue with labels and assignees. |
| `update_issue` | Changes an issue's title, body, state, labels or assignees. |

Three rules keep writes safe:

- **Merge and approve need `expectedHeadSha`**, the head SHA from `pr_overview`. If someone pushed since, they refuse and show the new SHA, so nothing gets merged or approved without being read.
- **A failed write says what happened.** Either GitHub refused it and nothing changed, or the result is unknown and you should check before trying again.
- **A write with several steps that stops halfway fails loudly.** For example, a PR is created but adding a label fails. The error lists what was done, what failed and what was not tried, so the agent retries only the missing part.

## Asking before writes

By default a write runs as soon as the agent calls it. The `writes` setting changes that:

| Value | What happens |
|-------|--------------|
| `allow` (default) | Writes run without asking. |
| `confirm` | Before each `github_write` call, Pi shows what it will change and the text it will send, and runs it only if you say yes. A `gh` command in bash that changes GitHub (`gh pr comment`, `gh issue close`, `gh api -X POST` and the like) asks the same way. Without a UI (`pi -p`, JSON mode) these writes are refused. |
| `off` | `github_write` is not registered, and `gh` commands that change GitHub are blocked. The agent can only read. |

Set it in `~/.pi/agent/settings.json`, or in a project's `.pi/settings.json`, which wins over the global one:

```json
{ "pi-github": { "writes": "confirm" } }
```

- **Pi reads settings at startup.** Run `/reload` after you change it.
- **A project can loosen it.** Pi reads a project's settings only once you trust the project, but a trusted project can set `allow` over a global `confirm`.
- **An unknown value counts as `confirm`,** and Pi shows a warning.
- **The bash check is pattern matching.** It catches the `gh` commands an agent usually writes, so nothing gets posted by accident; it does not stop a deliberate bypass.

`github` is also marked read-only and `github_write` destructive (MCP tool annotations), so a permission extension can tell them apart.

## Watching CI

`watch_checks` starts watching a PR's checks and returns at once. The agent can keep working or stop. When no check is running any more, a message arrives with the result (passed, failed, no checks, timed out, or the PR was merged or closed) and the logs of the failed checks. The message starts a new turn, so the agent picks it up on its own.

- **How it notices changes.** If your GitHub account has [Event Streams](https://gh.io/event-streams-docs) (a preview, gh 2.105 or later), GitHub tells the watch when checks change. Otherwise it checks every 30 seconds. GitHub sends no event when a commit status changes, so while one is pending the watch checks every 30 seconds anyway. Either way, the result comes from reading the checks, not from the notification.
- **Right after a push** GitHub takes a moment to list the checks, so "no checks" counts only after 3 minutes. A watch gives up after 60 minutes and says which checks were still running.
- **Up to 5 watches at once.** They stop when Pi exits and start again when you reopen the session.
- **Waiting in the terminal is blocked.** `gh pr checks --watch`, `gh run watch` and `gh event listen` would freeze the agent until CI ends, so the agent is told to use `watch_checks` instead. Their `--help` still runs.

## Paging

Every list returns `perPage` items (20 by default, 100 at most), the total, and a `cursor` for the next page. A cursor only works for the same call with the same filters, so pages never skip or repeat. Replies stay under Pi's 50 KB limit by moving whole items to the next page.

## Other repositories

Pass `owner` and `repo` to work on a repository other than the current one. `id` is the issue, PR or discussion number.

## Credits

- Started as a fork of [maria-rcks/pi-github](https://github.com/maria-rcks/pi-github), which is now archived.
- The write tool and the PR review reads follow the GitHub tools in [T3 Code](https://github.com/pingdotgg/t3code) by [Ping](https://github.com/pingdotgg).

## Development

Built with [Effect](https://effect.website) 4. Each action is its own folder under `src/actions` (reads) or `src/writes` (writes). Effect loads only when a tool is used, a CI watch resumes or a bash command needs checking, so it doesn't slow down Pi's startup.

```bash
pnpm install
pnpm check   # types, lint, tests
```

To release, bump `version` in `package.json`, move the `## Unreleased` notes in `CHANGELOG.md` under the new version, and push a signed tag:

```bash
git tag -m "vX.Y.Z" vX.Y.Z && git push origin vX.Y.Z
```

CI then checks the tag matches `package.json`, runs `pnpm check`, publishes to npm and creates the GitHub release. npm scans each new version before it goes public, which can take several minutes.

## License

MIT
