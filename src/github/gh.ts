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

/** Whether a gh call only reads, or changes GitHub: it decides what a failure can promise. */
export type GhEffect = "read" | "write"

/** GitHub answered 4xx: it refused the request, so a write did not happen. */
const isRefused = (stderr: string): boolean => /HTTP 4\d\d|GraphQL: /.test(stderr)

/** What gh's stderr says, read for the one thing the caller can do about it. */
const adviceFor = (stderr: string, effect: GhEffect, isKilled: boolean): string => {
  if (effect === "write") {
    if (isKilled || !isRefused(stderr)) {
      return "The change may or may not have been made: read it back (github pr_overview or format) before retrying."
    }
    if (/rate limit/i.test(stderr)) return "GitHub refused it for the rate limit, so nothing changed; retry after it resets."
    if (/HTTP 40[13]|Resource not accessible|must have (admin|push|write)/i.test(stderr)) {
      return "GitHub refused it, so nothing changed: your gh token lacks permission here (`gh auth status` shows its scopes)."
    }
    return "GitHub refused it, so nothing changed: correct the request and retry."
  }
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
  readonly effect?: GhEffect
}> {
  override get message() {
    const why = this.isKilled ? `stopped after ${TIMEOUT_MS / 1000} s or by an abort` : `gh exited ${this.code}`
    return `github ${this.operation}: ${why}: ${this.stderr.trim().slice(0, 500) || "(no stderr)"}. ${adviceFor(this.stderr, this.effect ?? "read", this.isKilled)}`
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

const ErrorItem = Schema.Union([
  Schema.String,
  Schema.Struct({
    message: Schema.optional(Schema.String),
    resource: Schema.optional(Schema.String),
    field: Schema.optional(Schema.String),
    code: Schema.optional(Schema.String)
  })
])

const ErrorBody = Schema.Struct({ message: Schema.String, errors: Schema.optional(Schema.Array(ErrorItem)) })

const decodeErrorBody = Schema.decodeUnknownResult(Schema.fromJsonString(ErrorBody))

/**
 * GitHub's own reason from the error body `gh api` prints on stdout when a
 * request fails (gh's stderr carries only the status line); `undefined` when
 * stdout is not such a body.
 */
export const githubReasonOf = (stdout: string): string | undefined =>
  Result.match(decodeErrorBody(stdout.trim()), {
    onFailure: () => undefined,
    onSuccess: (body) => {
      const items = (body.errors ?? []).map((item) =>
        typeof item === "string"
          ? item
          : item.message ?? [item.resource, item.field, item.code].filter((part) => part !== undefined).join(" ")
      ).filter((item) => item !== "")
      return items.length === 0 ? body.message : items.join("; ")
    }
  })

/** The gh CLI. The seam tests replace. */
export class Gh extends Context.Service<Gh, {
  /**
   * stdout of `gh <args>`; fails on a nonzero exit, a timeout, or an abort.
   * `effect` defaults to read; `timeoutMs` to 60 s, longer only for a call
   * that waits on purpose, such as `gh event listen`.
   */
  readonly run: (operation: string, args: ReadonlyArray<string>, effect?: GhEffect, timeoutMs?: number) => Effect.Effect<string, GhFailed>
}>()("github/Gh") {
  static readonly fromPi = (pi: ExtensionAPI) =>
    Gh.of({
      run: Effect.fn("github.gh")(function*(operation, args, effect = "read", timeoutMs = TIMEOUT_MS) {
        yield* Effect.annotateCurrentSpan({
          "github.operation": operation,
          "github.effect": effect,
          "gh.args": args.filter((a) => !/^(query|body)=/.test(a)).join(" ").slice(0, 300)
        })
        const result = yield* Effect.tryPromise({
          try: (signal) => pi.exec("gh", [...args], { signal, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES }),
          catch: (cause) => new GhFailed({ operation, code: -1, stderr: String(cause), isKilled: false, effect })
        })
        if (result.code !== 0 || result.killed) {
          const reason = githubReasonOf(result.stdout)
          const stderr = reason === undefined ? result.stderr : `${result.stderr.trim()}: ${reason}`
          return yield* new GhFailed({ operation, code: result.code, stderr, isKilled: result.killed, effect })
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

/** One `gh api` field: strings go raw (`-f`, so `@` and digits stay text), numbers and booleans typed (`-F`). */
export type Field = readonly [name: string, value: string | number | boolean]

const fieldArgs = (fields: ReadonlyArray<Field>): ReadonlyArray<string> =>
  fields.flatMap(([name, value]) => (typeof value === "string" ? ["-f", `${name}=${value}`] : ["-F", `${name}=${value}`]))

/** A GraphQL query; `effect: "write"` for a mutation, so a failure says whether it happened. */
export const graphql = <S extends Schema.Top & { readonly DecodingServices: never }>(
  operation: string,
  query: string,
  variables: Readonly<Record<string, string | number | boolean | undefined>>,
  schema: S,
  effect: GhEffect = "read"
) =>
  Effect.flatMap(Gh, (gh) => {
    const fields = Object.entries(variables).flatMap(([name, value]): ReadonlyArray<Field> => (value === undefined ? [] : [[name, value]]))
    return gh.run(operation, ["api", "graphql", "-f", `query=${query}`, ...fieldArgs(fields)], effect).pipe(Effect.flatMap(decodeJson(operation, schema)))
  })

/**
 * A REST write: `gh api -X <method> <path>` with `fields`. Nested and array
 * fields use gh's own syntax (`labels[]`, `comments[][path]`). `schema`
 * decodes the answer; pass `undefined` for endpoints that answer 204.
 */
export const restSend = <S extends Schema.Top & { readonly DecodingServices: never }>(
  operation: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  fields: ReadonlyArray<Field>,
  schema: S
) =>
  Effect.flatMap(Gh, (gh) =>
    gh.run(operation, ["api", "-X", method, path, ...fieldArgs(fields)], "write").pipe(Effect.flatMap(decodeJson(operation, schema))))

/** A REST write whose answer carries nothing the caller needs (204, or an object it ignores). */
export const restSendIgnoring = (operation: string, method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, fields: ReadonlyArray<Field>) =>
  Effect.flatMap(Gh, (gh) => Effect.asVoid(gh.run(operation, ["api", "-X", method, path, ...fieldArgs(fields)], "write")))
