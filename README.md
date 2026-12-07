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

One tool, `github`, with an `action`.

| Action | Does | Scope |
|--------|------|-------|
| `format` | Thread → chronological markdown. Filters: `author`, `kind`, `since`, `until`, `contains` | issue / PR / discussion |
| `list_participants` | Everyone in the thread, with roles and entry counts | thread |
| `list_images` | Images in a thread, numbered | thread |
| `download_image` | Save one image by `imageId` and show it | thread |
| `list_issues` | Issues (never PRs). `state`, `query` with GitHub search qualifiers | repo |
| `list_prs` | PRs with draft and review state. `state`, `query` | repo |
| `pr_overview` | State, branches, latest review per reviewer, checks, largest files. Toggle with `includeFiles`/`includeReviews`/`includeChecks` | PR |
| `list_changes` | Changed files, numbered | PR |
| `get_change` | One file's diff by `changeId` | PR |
| `list_pr_commits` | Commits, oldest first | PR |
| `get_pr_commit` | One commit's message and diffs by `commitSha` (or prefix) | PR |
| `list_review_comments` | Diff comments by file and thread. Filters: `author`, `path`, `since`, `until` | PR |
| `list_pr_checks` | Check runs, failures first | PR |
| `read_file` | Numbered lines. `startLine`, `endLine`, `ref` | repo |
| `list_directory` | Directory entries. `path`, `ref` | repo |
| `glob_files` | Paths matching `filePattern` (`src/**/*.ts`, `**/*.{md,mdx}`). `ref` | repo |
| `search_code` | GitHub code search with matching fragments. `query`, `path` | repo |
| `search_commits` | Commit search. `query`, `author`, `since`, `until` | repo |

## Paging

Every list returns exactly `perPage` items (default 20, max 100) until the last page, says how many there are in total, and ends with the `cursor` for the next page. A cursor only works for the same call with the same filters, so a page is never skipped or repeated. Replies stay under Pi's 50 KB output limit by moving whole items to the next page.

## Params

- `owner`, `repo`: optional; read from `git remote origin` (in a fork, the fork).
- `id`: issue, PR or discussion number. `entity` (`issue | pr | discussion`) is detected when left out.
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
