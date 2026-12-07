/** list_images: every image in a thread, numbered for download_image. */
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { collectImages } from "../../github/images.ts"
import { Reads } from "../../github/reads.ts"
import { slug } from "../../github/repo.ts"
import { renderPage } from "../../paging.ts"
import { defineAction, entityOf, keyOf, parseTarget, perPageOf, reply, startOf, type Target } from "../action.ts"

export default defineAction<Target & { readonly perPage: number }>({
  parse: (params) => Result.map(parseTarget(params), (target) => ({ ...target, perPage: perPageOf(params) })),
  run: Effect.fn("github.images")(function*(request, call) {
    const entity = yield* entityOf(call, request)
    const thread = yield* Effect.flatMap(Reads, (reads) => reads.thread(call.repo, entity, request.id))
    const images = collectImages(thread.entries)
    const key = keyOf(call, `#${request.id}`)
    const position = yield* startOf(call, key)
    const out = renderPage({
      key,
      perPage: request.perPage,
      position,
      source: { kind: "Offset" },
      total: images.length,
      items: images.slice(position.shown, position.shown + request.perPage),
      header: (range) => [`# Images in ${slug(call.repo)}#${request.id}: ${images.length}`, range],
      line: (image) => `- image #${image.id}: ${image.url}${image.alt === undefined ? "" : ` (${image.alt})`}`,
      footer: () => ["download_image with imageId saves one and shows it."],
      empty: `${slug(call.repo)}#${request.id} has no images.`
    })
    return reply(out.text, { repo: slug(call.repo), number: request.id, total: out.total, shown: out.shown, cursor: out.cursor })
  })
})
