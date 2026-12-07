/**
 * github: one `github` tool over the gh CLI. This slice lists issues and pull
 * requests through GitHub's GraphQL search, a page at a time: each reply gives
 * the total and an opaque cursor bound to its search, so paging never skips,
 * repeats, or mixes pull requests into issues.
 */
import { defineExtension } from "./effect/manifest.ts"
import { spec } from "./spec.ts"

export default defineExtension(spec, () => import("./program.ts"))
