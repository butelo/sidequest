import {
  base64FromDataUrl,
  dataUrlMime,
  isSupportedImageMime,
  normalizeImageMime,
} from "./images.js"

/**
 * Translate Sidequest's provider-neutral messages into the shapes the two
 * supported HTTP APIs accept. A message is `{ role, content, images }`, where
 * `images` is an array of `{ mimeType, dataUrl }` — plain text messages stay
 * plain strings, and messages with images become content-part arrays.
 */

function imageParts(images) {
  const list = Array.isArray(images) ? images : []
  const parts = []
  for (const image of list) {
    const dataUrl = typeof image?.dataUrl === "string" ? image.dataUrl : ""
    if (!dataUrl.startsWith("data:image/")) continue
    const mimeType = dataUrlMime(dataUrl) || normalizeImageMime(image?.mimeType)
    if (!isSupportedImageMime(mimeType)) continue
    parts.push({ mimeType, dataUrl })
  }
  return parts
}

export function hasImages(messages) {
  return (Array.isArray(messages) ? messages : []).some(
    (message) => imageParts(message?.images).length > 0,
  )
}

export function messageText(message) {
  return typeof message?.content === "string" ? message.content : ""
}

export function buildOpenAIMessages(messages) {
  const built = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message?.role === "assistant" ? "assistant" : "user"
    const text = messageText(message)
    const images = imageParts(message?.images)
    if (!text.trim() && !images.length) continue
    if (!images.length) {
      built.push({ role, content: text })
      continue
    }
    const content = []
    if (text.trim()) content.push({ type: "text", text })
    for (const image of images) {
      content.push({ type: "image_url", image_url: { url: image.dataUrl, detail: "high" } })
    }
    built.push({ role, content })
  }
  return built
}

function anthropicBlocks(message) {
  const blocks = []
  for (const image of imageParts(message?.images)) {
    blocks.push({
      type: "image",
      source: {
        type: "base64",
        media_type: image.mimeType,
        data: base64FromDataUrl(image.dataUrl),
      },
    })
  }
  const text = messageText(message)
  if (text.trim()) blocks.push({ type: "text", text })
  return blocks
}

function mergeContent(left, right) {
  if (typeof left === "string" && typeof right === "string") return `${left}\n\n${right}`
  const blocks = typeof left === "string" ? [{ type: "text", text: left }] : [...left]
  const incoming = typeof right === "string" ? [{ type: "text", text: right }] : right
  for (const block of incoming) {
    const last = blocks[blocks.length - 1]
    if (block.type === "text" && last?.type === "text") {
      blocks[blocks.length - 1] = { type: "text", text: `${last.text}\n\n${block.text}` }
    } else {
      blocks.push(block)
    }
  }
  return blocks
}

/**
 * Anthropic requires strictly alternating turns that start with the user.
 * Consecutive same-role messages (for example after a stop and retry) are
 * merged rather than rejected.
 */
export function buildAnthropicMessages(messages) {
  const merged = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message?.role === "assistant" ? "assistant" : "user"
    const blocks = anthropicBlocks(message)
    if (!blocks.length) continue
    const content = blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : blocks
    if (merged.length && merged[merged.length - 1].role === role) {
      merged[merged.length - 1] = {
        role,
        content: mergeContent(merged[merged.length - 1].content, content),
      }
    } else {
      merged.push({ role, content })
    }
  }
  if (!merged.length || merged[0].role !== "user") {
    merged.unshift({ role: "user", content: "(The reader has not asked anything yet.)" })
  }
  return merged
}
