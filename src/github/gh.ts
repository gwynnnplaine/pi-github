/**
 * The gh CLI, the one boundary every action reads GitHub through, and the
 * errors it raises. Each helper decodes gh's stdout once, into a typed value,
 * so actions never see raw JSON.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

/** Each gh call. A `--paginate` read of a large PR takes a few seconds. */
const TIMEOUT_MS = 60_000

/** Bounds one gh answer; GitHub's largest list (3,000 PR files with patches) fits well inside. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

/** What gh's stderr says, read for the one thing the caller can do about it. */
const adviceFor = (stderr: string): string => {
  if (/gh auth login|not logged in|authentication|bad credentials/i.test(stderr)) return "Run `gh auth login`, then retry."
  if (/rate limit/i.test(stderr)) return "GitHub's rate limit is spent; retry after it resets (`gh api rate_limit` shows when)."
  if (/could not resolve to a|not found|HTTP 404/i.test(stderr)) return "Check owner, repo and the number or path, and that your gh account can see them."
  if (/ENOENT|command not found/i.test(stderr)) return "Install the GitHub CLI (https://cli.github.com) and put gh on PATH."
  return "Reads are safe to retry."
}

export class GhFailed extends Data.TaggedError("GhFailed")<{
  readonly operation: string
  readonly code: number
  readonly stderr: string
  readonly isKilled: boolean
}> {
  override get message() {
    const why = this.isKilled ? `stopped after ${TIMEOUT_MS / 1000} s or by an abort` : `gh exited ${this.code}`
    return `github ${this.operation}: ${why}: ${this.stderr.trim().slice(0, 500) || "(no stderr)"}. ${adviceFor(this.stderr)}`
  }

  /** GitHub answered 404, or GraphQL could not resolve the object. */
  get isNotFound(): boolean {
    return /HTTP 404|Not Found|Could not resolve to a/i.test(this.stderr)
  }
}

/** gh answered with output its schema does not describe: a GitHub or gh change this tool does not know. */
export class UnexpectedResponse extends Data.TaggedError("UnexpectedResponse")<{
  readonly operation: string
  readonly reason: string
}> {
  override get message() {
    return `github ${this.operation}: GitHub's answer did not decode (${this.reason.slice(0, 300)}). Retry once; if it repeats, this tool needs updating (\`gh --version\` helps the report).`
  }
}

/** The gh CLI. The seam tests replace. */
export class Gh extends Context.Service<Gh, {
  /** stdout of `gh <args>` run in `cwd`; fails on a nonzero exit, a timeout, or an abort. */
  readonly run: (operation: string, args: ReadonlyArray<string>, cwd?: string) => Effect.Effect<string, GhFailed>
}>()("github/Gh") {
  static readonly fromPi = (pi: ExtensionAPI) =>
    Gh.of({
      run: Effect.fn("github.gh")(function*(operation, args, cwd) {
        yield* Effect.annotateCurrentSpan({ "github.operation": operation, "gh.args": args.filter((a) => !a.startsWith("query=")).join(" ").slice(0, 300) })
        const result = yield* Effect.tryPromise({
          try: (signal) =>
            pi.exec("gh", [...args], { signal, timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, ...(cwd === undefined ? {} : { cwd }) }),
          catch: (cause) => new GhFailed({ operation, code: -1, stderr: String(cause), isKilled: false })
        })
        if (result.code !== 0 || result.killed) {
          return yield* new GhFailed({ operation, code: result.code, stderr: result.stderr, isKilled: result.killed })
        }
        return result.stdout
      })
    })
}

/** Decodes gh's stdout as JSON of `schema`, failing as `UnexpectedResponse` naming the operation. */
export const decodeJson = <S extends Schema.Top & { readonly DecodingServices: never }>(operation: string, schema: S) => {
  const decode = Schema.decodeUnknownResult(Schema.fromJsonString(schema))
  return (stdout: string): Effect.Effect<S["Type"], UnexpectedResponse> =>
    Result.match(decode(stdout), {
      onFailure: (error) => Effect.fail(new UnexpectedResponse({ operation, reason: String(error) })),
      onSuccess: (value) => Effect.succeed(value)
    })
}

/** `gh api <path>` decoded as `schema`. */
export const restGet = <S extends Schema.Top & { readonly DecodingServices: never }>(operation: string, path: string, schema: S, headers: ReadonlyArray<string> = []) =>
  Effect.flatMap(Gh, (gh) =>
    gh.run(operation, ["api", ...headers.flatMap((h) => ["-H", h]), path]).pipe(Effect.flatMap(decodeJson(operation, schema))))

/**
 * Every item of a paginated REST list, one gh call (`--paginate --slurp`
 * follows GitHub's Link headers). GitHub caps the lists this tool reads
 * (3,000 PR files, 250 PR commits), and MAX_OUTPUT_BYTES bounds the rest.
 */
export const restAll = <S extends Schema.Top & { readonly DecodingServices: never }>(operation: string, path: string, item: S) =>
  Effect.flatMap(Gh, (gh) =>
    gh.run(operation, ["api", "--paginate", "--slurp", withPerPage(path)]).pipe(
      Effect.flatMap(decodeJson(operation, Schema.Array(Schema.Array(item)))),
      Effect.map((pages) => pages.flat())
    ))

/** Every page of a paginated REST endpoint that answers an object per page (check runs). */
export const restAllPages = <S extends Schema.Top & { readonly DecodingServices: never }>(operation: string, path: string, page: S) =>
  Effect.flatMap(Gh, (gh) =>
    gh.run(operation, ["api", "--paginate", "--slurp", withPerPage(path)]).pipe(
      Effect.flatMap(decodeJson(operation, Schema.Array(page)))
    ))

const withPerPage = (path: string): string => `${path}${path.includes("?") ? "&" : "?"}per_page=100`

/** A GraphQL query; string variables go raw (`-f`), numbers typed (`-F`). */
export const graphql = <S extends Schema.Top & { readonly DecodingServices: never }>(
  operation: string,
  query: string,
  variables: Readonly<Record<string, string | number | undefined>>,
  schema: S
) =>
  Effect.flatMap(Gh, (gh) => {
    const args = ["api", "graphql", "-f", `query=${query}`]
    for (const [name, value] of Object.entries(variables)) {
      if (value === undefined) continue
      args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`)
    }
    return gh.run(operation, args).pipe(Effect.flatMap(decodeJson(operation, schema)))
  })
