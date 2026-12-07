# Changelog

## Unreleased

- Rebuilt on Effect 4 and `@earendil-works/pi-schema` (no typebox), with pi-rex's startup split: Effect loads on the first call.
- `list_issues` and `list_prs` page through GitHub's GraphQL search: exactly `perPage` results until the last page, the total in every reply, and an opaque cursor bound to its search. `list_issues` no longer mixes in pull requests and comes back short.
- `query` takes GitHub search qualifiers (`label:bug`, `review-requested:@me`, `is:draft`); `state` picks open, closed or all.
- gh failures show gh's own error and a way forward, not "Unexpected end of JSON input"; failures are Pi tool errors, and Pi's abort stops gh.
- Replies stay under Pi's 50 KB limit by moving whole items to the next page.
