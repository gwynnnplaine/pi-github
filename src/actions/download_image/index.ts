/**
 * download_image: saves one thread image to disk and, when it is a format the
 * model reads (PNG, JPEG, GIF, WebP) and small enough, shows it in the reply.
 */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { join } from "node:path"
import { Downloads } from "../../github/download.ts"
import { collectImages, extensionOf } from "../../github/images.ts"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import { defineAction, entityOf, NotFound, parseTarget, type Reply, type Target } from "../action.ts"

/** Images up to this size are attached to the reply; larger ones are only saved. */
const MAX_INLINE_BYTES = 4 * 1024 * 1024

const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

const SNIFF: ReadonlyArray<readonly [string, ReadonlyArray<number>]> = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/gif", [0x47, 0x49, 0x46, 0x38]],
  ["image/webp", [0x52, 0x49, 0x46, 0x46]]
]

/** The image type, from its first bytes when the server's Content-Type is missing or generic. */
export const mimeOf = (bytes: Uint8Array, contentType: string): string => {
  if (contentType.startsWith("image/")) return contentType
  for (const [mime, magic] of SNIFF) {
    if (magic.every((byte, i) => bytes[i] === byte)) return mime
  }
  return contentType
}

interface DownloadRequest extends Target {
  readonly imageId: number
  readonly dir: string
}

export default defineAction<DownloadRequest>({
  parse: (params) => {
    const target = parseTarget(params)
    if (Result.isFailure(target)) return Result.fail(target.failure)
    if (params.imageId === undefined) return Result.fail("imageId is required: the image number list_images or format printed.")
    return Result.succeed({ ...target.success, imageId: params.imageId, dir: params.tmpDir ?? "/tmp" })
  },
  run: Effect.fn("github.download_image")(function*(request, call) {
    const entity = yield* entityOf(call, request)
    const thread = yield* Effect.flatMap(Reads, (reads) => reads.thread(call.repo, entity, request.id))
    const images = collectImages(thread.entries)
    const image = images.find((candidate) => candidate.id === request.imageId)
    if (image === undefined) {
      return yield* new NotFound({
        action: call.action,
        what: `image #${request.imageId} in ${slug(call.repo)}#${request.id}`,
        hint: images.length === 0 ? "The thread has no images." : `Its images are #1 to #${images.length}; list_images shows them.`
      })
    }
    const downloads = yield* Downloads
    const token = yield* downloads.token
    const { bytes, contentType } = yield* downloads.fetch(image.url, token)
    const file = join(request.dir, `github-${call.repo.owner}-${call.repo.name}-${request.id}-image-${image.id}${extensionOf(image.url)}`)
    yield* downloads.save(file, bytes)
    const mime = mimeOf(bytes, contentType)
    const isShown = INLINE_TYPES.has(mime) && bytes.byteLength <= MAX_INLINE_BYTES
    const text = [
      `Saved image #${image.id} from ${slug(call.repo)}#${request.id} to ${file} (${mime || "unknown type"}, ${bytes.byteLength} bytes).`,
      `Source: ${image.url}`,
      isShown ? "It is attached below." : "Not attached: read the file to view it."
    ].join("\n")
    const result: Reply = {
      content: isShown
        ? [{ type: "text", text }, { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: mime }]
        : [{ type: "text", text }],
      details: { repo: slug(call.repo), number: request.id, imageId: image.id, file, mime, bytes: bytes.byteLength }
    }
    return result
  })
})
