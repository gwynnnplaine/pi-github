/** Repository content: files, directories, the file tree, and GitHub's code and commit search. */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { SEARCH_LIMIT } from "../paging.ts"
import { type Gh, type GhFailed, restGet, type UnexpectedResponse } from "./gh.ts"
import type { Repo } from "./repo.ts"

const base = (repo: Repo) => `/repos/${repo.owner}/${repo.name}`

const refQuery = (ref: string | undefined): string => (ref === undefined ? "" : `?ref=${encodeURIComponent(ref)}`)

const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/")

const Entry = Schema.Struct({ name: Schema.String, path: Schema.String, type: Schema.String, size: Schema.optional(Schema.Int) })
const FileJson = Schema.Struct({
  type: Schema.Literal("file"),
  path: Schema.String,
  encoding: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  size: Schema.Int
})

/** What a contents path holds. GitHub sends a file's content only up to 1 MB. */
export type Contents =
  | { readonly kind: "File"; readonly path: string; readonly text: string | undefined; readonly size: number }
  | { readonly kind: "Directory"; readonly entries: ReadonlyArray<typeof Entry.Type> }
  | { readonly kind: "Other"; readonly type: string }

const ContentsJson = Schema.Union([Schema.Array(Entry), FileJson, Schema.Struct({ type: Schema.String })])

const isEntryList = (json: typeof ContentsJson.Type): json is ReadonlyArray<typeof Entry.Type> => Array.isArray(json)

export const fetchContents = (operation: string, repo: Repo, path: string, ref: string | undefined) =>
  restGet(operation, `${base(repo)}/contents/${encodePath(path)}${refQuery(ref)}`, ContentsJson).pipe(
    Effect.map((json): Contents => {
      if (isEntryList(json)) return { kind: "Directory", entries: json }
      if ("size" in json && json.type === "file") {
        const text = json.content === undefined || json.content === ""
          ? undefined
          : json.encoding === "base64"
          ? Buffer.from(json.content.replaceAll("\n", ""), "base64").toString("utf8")
          : json.content
        return { kind: "File", path: json.path, text, size: json.size }
      }
      return { kind: "Other", type: json.type }
    })
  )

const TreeJson = Schema.Struct({
  truncated: Schema.Boolean,
  tree: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String }))
})

/** Every file path at `ref`; `isTruncated` when GitHub stopped short (over 100,000 entries). */
export const fetchTree = (operation: string, repo: Repo, ref: string | undefined) =>
  restGet(operation, `${base(repo)}/git/trees/${encodeURIComponent(ref ?? "HEAD")}?recursive=1`, TreeJson).pipe(
    Effect.map((json) => ({
      paths: json.tree.filter((node) => node.type === "blob").map((node) => node.path),
      isTruncated: json.truncated
    }))
  )

/** One window of a REST search: results `offset` to `offset + size`, read in GitHub pages of 100 (one or two calls). */
const searchWindow = <
  S extends Schema.Top & {
    readonly DecodingServices: never
    readonly Type: { readonly total_count: number; readonly items: ReadonlyArray<unknown> }
  }
>(
  operation: string,
  endpoint: string,
  q: string,
  offset: number,
  size: number,
  page: S,
  accept: string
): Effect.Effect<{ readonly total: number; readonly items: ReadonlyArray<S["Type"]["items"][number]> }, GhFailed | UnexpectedResponse, Gh> => {
  const end = Math.min(offset + size, SEARCH_LIMIT)
  const first = Math.floor(offset / 100) + 1
  const last = Math.max(first, Math.floor((end - 1) / 100) + 1)
  const pages = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  return Effect.forEach(
    pages,
    (n) => restGet(operation, `/search/${endpoint}?q=${encodeURIComponent(q)}&per_page=100&page=${n}`, page, [`Accept: ${accept}`]),
    { concurrency: 2 }
  ).pipe(
    Effect.map((answers: ReadonlyArray<S["Type"]>) => ({
      total: answers[0]?.total_count ?? 0,
      items: answers.flatMap((a): ReadonlyArray<S["Type"]["items"][number]> => a.items).slice(offset - (first - 1) * 100, end - (first - 1) * 100)
    }))
  )
}

const CodeItem = Schema.Struct({
  path: Schema.String,
  html_url: Schema.String,
  text_matches: Schema.optional(Schema.Array(Schema.Struct({ property: Schema.String, fragment: Schema.String })))
})

export interface CodeHit {
  readonly path: string
  readonly url: string
  readonly fragments: ReadonlyArray<string>
}

export const searchCode = (operation: string, q: string, offset: number, size: number) =>
  searchWindow(operation, "code", q, offset, size, Schema.Struct({ total_count: Schema.Int, items: Schema.Array(CodeItem) }), "application/vnd.github.text-match+json").pipe(
    Effect.map(({ total, items }) => ({
      total,
      items: items.map((hit): CodeHit => ({
        path: hit.path,
        url: hit.html_url,
        fragments: (hit.text_matches ?? []).filter((m) => m.property === "content").map((m) => m.fragment.trim())
      }))
    }))
  )

const CommitItem = Schema.Struct({
  sha: Schema.String,
  html_url: Schema.String,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  commit: Schema.Struct({ message: Schema.String, author: Schema.Struct({ name: Schema.String, date: Schema.String }) })
})

export interface CommitHit {
  readonly sha: string
  readonly author: string
  readonly date: string
  readonly message: string
  readonly url: string
}

export const searchCommits = (operation: string, q: string, offset: number, size: number) =>
  searchWindow(operation, "commits", q, offset, size, Schema.Struct({ total_count: Schema.Int, items: Schema.Array(CommitItem) }), "application/vnd.github+json").pipe(
    Effect.map(({ total, items }) => ({
      total,
      items: items.map((hit): CommitHit => ({
        sha: hit.sha,
        author: hit.author?.login ?? hit.commit.author.name,
        date: hit.commit.author.date,
        message: hit.commit.message.split("\n")[0]?.trim() ?? "",
        url: hit.html_url
      }))
    }))
  )
