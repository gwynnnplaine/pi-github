/** Downloading an image attachment and saving it: the HTTP and file system seam download_image needs. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { PiApi } from "../effect/program.ts"

/** Larger attachments are refused rather than read into memory. */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024

const TIMEOUT_MS = 30_000

export class DownloadFailed extends Data.TaggedError("DownloadFailed")<{
  readonly url: string
  readonly reason: string
}> {
  override get message() {
    return `github download_image: ${this.url}: ${this.reason}. Downloads are safe to retry; a private attachment needs \`gh auth login\` with access to the repository.`
  }
}

export interface Downloaded {
  readonly bytes: Uint8Array
  /** The response's Content-Type, without parameters; "" when absent. */
  readonly contentType: string
}

export class Downloads extends Context.Service<Downloads, {
  /** GET `url`, with `token` as a bearer token when given (private attachments need it). */
  readonly fetch: (url: string, token: string | undefined) => Effect.Effect<Downloaded, DownloadFailed>
  readonly save: (path: string, bytes: Uint8Array) => Effect.Effect<void, DownloadFailed>
  /** gh's token, or `undefined` when gh is not logged in. */
  readonly token: Effect.Effect<string | undefined>
}>()("github/Downloads") {
  static readonly fromPi = (pi: ExtensionAPI) =>
    Downloads.of({
      fetch: Effect.fn("github.download")(function*(url, token) {
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            fetch(url, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
              headers: { "User-Agent": "pi-github", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) }
            }),
          catch: (cause) => new DownloadFailed({ url, reason: String(cause) })
        })
        if (!response.ok) return yield* new DownloadFailed({ url, reason: `HTTP ${response.status} ${response.statusText}` })
        const length = Number(response.headers.get("content-length") ?? "0")
        if (length > MAX_IMAGE_BYTES) return yield* new DownloadFailed({ url, reason: `${length} bytes is over the ${MAX_IMAGE_BYTES}-byte limit` })
        const buffer = yield* Effect.tryPromise({
          try: () => response.arrayBuffer(),
          catch: (cause) => new DownloadFailed({ url, reason: `reading the body: ${String(cause)}` })
        })
        return { bytes: new Uint8Array(buffer), contentType: (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "" }
      }),
      save: (path, bytes) =>
        Effect.tryPromise({
          try: async () => {
            await mkdir(dirname(path), { recursive: true })
            await writeFile(path, bytes)
          },
          catch: (cause) => new DownloadFailed({ url: path, reason: `saving: ${String(cause)}` })
        }),
      token: Effect.tryPromise(() => pi.exec("gh", ["auth", "token"], { timeout: 10_000 })).pipe(
        Effect.map((result) => (result.code === 0 && result.stdout.trim() !== "" ? result.stdout.trim() : undefined)),
        Effect.orElseSucceed(() => undefined)
      )
    })

  static readonly layer = Layer.effect(Downloads, Effect.map(PiApi, Downloads.fromPi))
}
