/**
 * Image attachments for the reading companion.
 *
 * Screenshots and diagram crops are decoded, trimmed to a sensible size for
 * vision models, re-encoded (which also drops metadata) and carried as data
 * URLs. Everything here is local: an image only leaves the machine when the
 * reader sends it to a vision-capable provider.
 */

export const SUPPORTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"]
export const MAX_ATTACHMENTS = 4
export const MAX_IMAGE_EDGE = 1600
export const MAX_INPUT_BYTES = 24 * 1024 * 1024
// A screenshot at this size stays legible for text-heavy diagrams while
// keeping conversation files (and the provider request) reasonably small.
export const MAX_ENCODED_BYTES = 700_000
export const MAX_DATA_URL_CHARS = 1_200_000

// The desktop app stores conversations in one JSON file with a 16 MB cap; the
// browser demo stores them in localStorage. Both get a budget for image data,
// with the oldest screenshots dropped first when a conversation grows too big.
export const MAX_SAVED_IMAGE_CHARS_TAURI = 9_000_000
export const MAX_SAVED_IMAGE_CHARS_BROWSER = 3_000_000

const EXTENSION_FOR_TYPE = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
}

const TYPE_FOR_EXTENSION = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
  svg: "image/svg+xml",
}

// TIFF, BMP and SVG can arrive from the clipboard or a folder even though they
// are not sent to providers as-is; canvas re-encodes them into a raster format.
const INPUT_IMAGE_TYPES = new Set([
  ...SUPPORTED_IMAGE_TYPES,
  "image/tiff",
  "image/bmp",
  "image/svg+xml",
])

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `img-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function normalizeImageMime(type) {
  const value = String(type ?? "")
    .trim()
    .toLowerCase()
  return value === "image/jpg" ? "image/jpeg" : value
}

export function isSupportedImageMime(type) {
  return SUPPORTED_IMAGE_TYPES.includes(normalizeImageMime(type))
}

function mimeForName(name) {
  const extension = String(name ?? "")
    .split(".")
    .pop()
    ?.toLowerCase()
  return TYPE_FOR_EXTENSION[extension] ?? ""
}

function resolvedMime(blob, name) {
  const fromBlob = normalizeImageMime(blob?.type)
  if (INPUT_IMAGE_TYPES.has(fromBlob)) return fromBlob
  const fromName = mimeForName(name)
  return INPUT_IMAGE_TYPES.has(fromName) ? fromName : ""
}

export function dataUrlMime(dataUrl) {
  const match = /^data:([^;,]+);base64,/i.exec(String(dataUrl ?? ""))
  return match ? normalizeImageMime(match[1]) : ""
}

export function base64FromDataUrl(dataUrl) {
  const value = String(dataUrl ?? "")
  const comma = value.indexOf(",")
  return comma === -1 ? "" : value.slice(comma + 1)
}

export function estimateDataUrlBytes(dataUrl) {
  const base64 = base64FromDataUrl(dataUrl)
  if (!base64) return 0
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

function nameForType(name, mimeType) {
  const base =
    String(name ?? "")
      .replace(/\.[a-z0-9]+$/i, "")
      .trim()
      .slice(0, 80) || "Screenshot"
  return `${base}.${EXTENSION_FOR_TYPE[mimeType] ?? "png"}`
}

/**
 * Validate an attachment read back from storage. Images whose data URL was
 * dropped by the conversation size budget are kept as metadata-only chips.
 */
export function sanitizeAttachment(raw) {
  if (!raw || typeof raw !== "object") return null
  const name =
    typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 120) : "Screenshot"
  let dataUrl = typeof raw.dataUrl === "string" ? raw.dataUrl : ""
  if (dataUrl && !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(dataUrl)) return null
  if (dataUrl.length > MAX_DATA_URL_CHARS) dataUrl = ""
  const mimeType = dataUrl ? dataUrlMime(dataUrl) : normalizeImageMime(raw.mimeType)
  const width = Math.max(0, Math.min(20_000, Number(raw.width) || 0))
  const height = Math.max(0, Math.min(20_000, Number(raw.height) || 0))
  const bytes = Math.max(0, Number(raw.bytes) || estimateDataUrlBytes(dataUrl))
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : newId(),
    name,
    mimeType: isSupportedImageMime(mimeType) ? mimeType : "image/png",
    dataUrl,
    width,
    height,
    bytes,
    createdAt: Number(raw.createdAt) || Date.now(),
    omitted: Boolean(raw.omitted) || !dataUrl,
  }
}

/** Keep the newest images within a character budget, for saving only. */
export function limitImageHistory(topics, maxChars) {
  const list = Array.isArray(topics) ? topics : []
  let remaining = Math.max(0, Number(maxChars) || 0)
  if (!remaining) return list
  const omitted = new Set()
  const keyFor = (topic, message, attachment, index, position) =>
    `${topic?.id ?? ""}:${message?.id ?? index}:${attachment?.id ?? position}`
  const ranked = [...list].sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
  for (const topic of ranked) {
    const messages = Array.isArray(topic?.messages) ? topic.messages : []
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      const attachments = Array.isArray(message?.attachments) ? message.attachments : []
      for (let position = attachments.length - 1; position >= 0; position -= 1) {
        const attachment = attachments[position]
        const dataUrl = typeof attachment?.dataUrl === "string" ? attachment.dataUrl : ""
        if (!dataUrl) continue
        if (dataUrl.length <= remaining) {
          remaining -= dataUrl.length
        } else {
          omitted.add(keyFor(topic, message, attachment, index, position))
        }
      }
    }
  }
  if (!omitted.size) return list
  return list.map((topic) => ({
    ...topic,
    messages: (Array.isArray(topic.messages) ? topic.messages : []).map((message, index) => {
      if (!Array.isArray(message.attachments)) return message
      const keys = message.attachments.map((attachment, position) =>
        keyFor(topic, message, attachment, index, position),
      )
      if (!keys.some((key) => omitted.has(key))) return message
      return {
        ...message,
        attachments: message.attachments.map((attachment, position) =>
          omitted.has(keys[position])
            ? { ...attachment, dataUrl: "", omitted: true }
            : attachment,
        ),
      }
    }),
  }))
}

function loadImageElement(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error("That image could not be read."))
    }
    image.src = url
  })
}

async function loadImageSource(blob) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(blob, { imageOrientation: "from-image" })
    } catch {
      /* fall through to an <img> */
    }
  }
  return loadImageElement(blob)
}

function drawIntoCanvas(source, sourceRect, width, height) {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const context = canvas.getContext("2d")
  if (!context) throw new Error("This image could not be prepared.")
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = "high"
  if (sourceRect) {
    context.drawImage(
      source,
      sourceRect.x,
      sourceRect.y,
      sourceRect.width,
      sourceRect.height,
      0,
      0,
      canvas.width,
      canvas.height,
    )
  } else {
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
  }
  return canvas
}

function targetSize(width, height) {
  const longest = Math.max(width, height)
  const scale = longest > MAX_IMAGE_EDGE ? MAX_IMAGE_EDGE / longest : 1
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality)
    } catch {
      resolve(null)
    }
  })
}

/** Pick the smallest useful encoding: PNG for small diagrams, WebP/JPEG for photos. */
async function encodeCanvas(canvas) {
  const order =
    canvas.width * canvas.height <= 1_000_000
      ? [
          ["image/png", undefined],
          ["image/webp", 0.92],
          ["image/jpeg", 0.9],
        ]
      : [
          ["image/webp", 0.92],
          ["image/jpeg", 0.9],
          ["image/png", undefined],
        ]
  let fallback = null
  for (const [type, quality] of order) {
    const blob = await canvasToBlob(canvas, type, quality)
    if (!blob) continue
    fallback ??= blob
    if (blob.size <= MAX_ENCODED_BYTES) return blob
  }
  return fallback
}

async function encodeToBudget(canvas) {
  let current = canvas
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const blob = await encodeCanvas(current)
    if (blob && blob.size <= MAX_ENCODED_BYTES) return { blob, canvas: current }
    if (attempt === 4) return blob ? { blob, canvas: current } : null
    const width = Math.max(1, Math.floor(current.width * 0.75))
    const height = Math.max(1, Math.floor(current.height * 0.75))
    current = drawIntoCanvas(current, null, width, height)
  }
  return null
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ""))
    reader.onerror = () => reject(new Error("That image could not be prepared."))
    reader.readAsDataURL(blob)
  })
}

async function attachmentFromCanvas(canvas, name) {
  if (!canvas?.width || !canvas?.height) throw new Error("That image could not be prepared.")
  const size = targetSize(canvas.width, canvas.height)
  const prepared =
    size.width === canvas.width && size.height === canvas.height
      ? canvas
      : drawIntoCanvas(canvas, null, size.width, size.height)
  const encoded = await encodeToBudget(prepared)
  if (!encoded?.blob) throw new Error("That image could not be prepared.")
  if (encoded.blob.size > MAX_ENCODED_BYTES * 1.4) {
    throw new Error("That image is too detailed to attach. Try a smaller crop.")
  }
  const mimeType = isSupportedImageMime(encoded.blob.type)
    ? normalizeImageMime(encoded.blob.type)
    : "image/png"
  const dataUrl = await blobToDataUrl(encoded.blob)
  if (dataUrl.length > MAX_DATA_URL_CHARS) {
    throw new Error("That image is too large to attach. Try a smaller crop.")
  }
  return {
    id: newId(),
    name: nameForType(name, mimeType),
    mimeType,
    dataUrl,
    width: encoded.canvas.width,
    height: encoded.canvas.height,
    bytes: encoded.blob.size,
    createdAt: Date.now(),
    omitted: false,
  }
}

/** Decode a pasted/dropped file, fit it to the vision-model limit and encode it. */
export async function createImageAttachment(blob, name = "Screenshot") {
  if (!blob || typeof blob.size !== "number") throw new Error("That file could not be read.")
  if (blob.size > MAX_INPUT_BYTES) {
    throw new Error("That image is larger than 24 MB. Try a smaller screenshot or crop.")
  }
  const mime = resolvedMime(blob, name)
  if (!mime) {
    throw new Error("Only image files (PNG, JPEG, WebP, GIF, TIFF, BMP or SVG) can be attached.")
  }
  // SVG has no bitmap dimensions of its own; an <img> resolves its intrinsic
  // size reliably, whereas createImageBitmap may refuse it.
  const source = mime === "image/svg+xml" ? await loadImageElement(blob) : await loadImageSource(blob)
  try {
    const width = Number(source.width ?? source.naturalWidth) || 0
    const height = Number(source.height ?? source.naturalHeight) || 0
    if (!width || !height) throw new Error("That image could not be read.")
    const size = targetSize(width, height)
    const canvas = drawIntoCanvas(source, null, size.width, size.height)
    return await attachmentFromCanvas(canvas, name)
  } finally {
    source.close?.()
  }
}

/** Turn an already-rendered crop (image region or PDF page area) into an attachment. */
export async function createImageAttachmentFromCanvas(canvas, name = "Snapshot") {
  return attachmentFromCanvas(canvas, name)
}

export function attachmentSummary(attachment) {
  const parts = []
  if (attachment?.width && attachment?.height) {
    parts.push(`${attachment.width}×${attachment.height}`)
  }
  return parts.join(" · ")
}
