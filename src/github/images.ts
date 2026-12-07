/** Images in thread bodies: markdown, HTML and bare image links, numbered in first-seen order. */
import type { Entry } from "./thread.ts"

export interface Image {
  /** 1-based, stable while the thread does not change. */
  readonly id: number
  readonly url: string
  readonly alt: string | undefined
}

const MARKDOWN = /!\[([^\]]*)\]\((\S+?)(?:\s+"[^"]*")?\)/g
const HTML = /<img[^>]*src=["']([^"']+)["'][^>]*>/gi
const BARE = /(https?:\/\/\S+\.(?:png|jpe?g|gif|webp|svg|bmp)(?:\?[^\s"')<>]+)?)/gi

const cleanUrl = (raw: string): string => raw.replace(/[)>]+$/, "").trim()

/** Image links in one body, in the order markdown, HTML, bare. */
export const imagesIn = (body: string): ReadonlyArray<{ readonly url: string; readonly alt: string | undefined }> => [
  ...[...body.matchAll(MARKDOWN)].map((m) => ({ url: cleanUrl(m[2] ?? ""), alt: m[1] || undefined })),
  ...[...body.matchAll(HTML)].map((m) => ({ url: (m[1] ?? "").trim(), alt: undefined })),
  ...[...body.matchAll(BARE)].map((m) => ({ url: (m[1] ?? "").trim(), alt: undefined }))
].filter((image) => image.url !== "")

/** Every distinct image in the thread, numbered from 1. */
export const collectImages = (entries: ReadonlyArray<Entry>): ReadonlyArray<Image> => {
  const seen = new Map<string, Image>()
  for (const entry of entries) {
    for (const image of imagesIn(entry.body)) {
      if (!seen.has(image.url)) seen.set(image.url, { id: seen.size + 1, url: image.url, alt: image.alt })
    }
  }
  return [...seen.values()]
}

/** `body` with each known image replaced by `[image #N]`, so the reply stays short and ids line up with download_image. */
export const tagImages = (body: string, images: ReadonlyArray<Image>): string => {
  const ids = new Map(images.map((image) => [image.url, image.id]))
  const tag = (full: string, url: string): string => {
    const id = ids.get(url)
    return id === undefined ? full : `[image #${id}]`
  }
  return body
    .replace(MARKDOWN, (full, _alt: string, url: string) => tag(full, cleanUrl(url)))
    .replace(HTML, (full, url: string) => tag(full, url.trim()))
    .replace(BARE, (full, url: string) => tag(full, url.trim()))
}

const EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"])

export const extensionOf = (url: string): string => {
  const path = url.split("?")[0] ?? url
  const dot = path.lastIndexOf(".")
  const ext = dot === -1 ? "" : path.slice(dot).toLowerCase()
  return EXTENSIONS.has(ext) ? ext : ".img"
}
