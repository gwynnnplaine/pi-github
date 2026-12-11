/**
 * github: one `github` tool over the gh CLI, with one folder per action under
 * ./actions. Every list replies a page at a time with its total and an opaque
 * cursor bound to its arguments, so paging never skips or repeats.
 */
import { defineExtension } from "./effect/manifest.ts"
import { entryOf } from "./gates.ts"
import { spec } from "./spec.ts"

export default defineExtension(spec, () => import("./program.ts"), entryOf)
