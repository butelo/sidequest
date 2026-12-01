import { isAbsolutePath, joinPath, normalizePath } from "./paths.js"

/**
 * Anchors are the small piece of location data stored with a question asked
 * about a passage. They are deliberately forgiving: the quote is the source of
 * truth and the structured coordinates are only a hint that lets a viewer
 * place the pin exactly when it still has them.
 */
export const MAX_ANCHOR_QUOTE = 4000

const PINNABLE_KINDS = new Set(["markdown", "text", "code", "html", "pdf"])

function clampPercent(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return null
  return Math.min(1, Math.max(0, number))
}

function wholeNumber(value) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0) return null
  return number
}

export function sanitizeAnchor(value) {
  if (!value || typeof value !== "object") return null
  const quote =
    typeof value.quote === "string" ? value.quote.slice(0, MAX_ANCHOR_QUOTE) : ""
  const kind =
    typeof value.kind === "string" && PINNABLE_KINDS.has(value.kind) ? value.kind : ""
  const anchor = { quote, kind }

  const line = wholeNumber(value.line)
  const ch = wholeNumber(value.ch)
  const endLine = wholeNumber(value.endLine)
  const endCh = wholeNumber(value.endCh)
  const page = wholeNumber(value.page)
  const textOffset = wholeNumber(value.textOffset)
  if (line !== null) anchor.line = line
  if (ch !== null) anchor.ch = ch
  if (endLine !== null) anchor.endLine = endLine
  if (endCh !== null) anchor.endCh = endCh
  if (page !== null) anchor.page = page
  if (textOffset !== null) anchor.textOffset = textOffset

  const xPct = clampPercent(value.xPct)
  const yPct = clampPercent(value.yPct)
  if (xPct !== null) anchor.xPct = xPct
  if (yPct !== null) anchor.yPct = yPct

  if (
    !quote &&
    !kind &&
    line === null &&
    page === null &&
    xPct === null &&
    yPct === null &&
    textOffset === null
  ) {
    return null
  }
  return anchor
}

/**
 * Lowercase and collapse whitespace, keeping a map back to the original string
 * so a match can be turned into a DOM/CodeMirror offset.
 */
function normalizeWithMap(value) {
  const text = String(value ?? "")
  let output = ""
  const map = []
  let pendingSpace = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (/\s/.test(char)) {
      pendingSpace = true
      continue
    }
    if (pendingSpace && output) {
      output += " "
      map.push(index)
    }
    pendingSpace = false
    const lower = char.toLowerCase()
    output += lower
    for (let offset = 0; offset < lower.length; offset += 1) map.push(index)
  }

  return { text: output, map }
}

function quoteCandidates(value) {
  const candidates = [value]
  for (const limit of [600, 300, 160, 80, 40]) {
    if (value.length <= limit) continue
    let cut = value.lastIndexOf(" ", limit)
    if (cut < limit * 0.5) cut = limit
    const candidate = value.slice(0, cut).trim()
    if (candidate.length >= 16 && !candidates.includes(candidate)) candidates.push(candidate)
  }
  return candidates
}

function rawEndFor(text, map, startIndex, length) {
  const next = map[startIndex + length]
  return next === undefined ? String(text).length : next
}

export function findQuoteOffset(text, quote) {
  const source = normalizeWithMap(text)
  const needle = normalizeWithMap(quote).text.trim()
  if (!source.text || !needle) return null

  for (const candidate of quoteCandidates(needle)) {
    const index = source.text.indexOf(candidate)
    if (index === -1) continue
    return {
      start: source.map[index] ?? 0,
      end: rawEndFor(text, source.map, index, candidate.length),
      matched: candidate === needle,
    }
  }
  return null
}

function resolveSource(source, workspaceRoot) {
  if (!source || typeof source !== "string") return ""
  if (isAbsolutePath(source)) return source
  if (!workspaceRoot) return source
  return joinPath(workspaceRoot, source)
}

export function documentPathForMessage(
  message,
  topic,
  { firstUser = false, workspaceRoot = "" } = {},
) {
  if (!message || !topic) return ""
  return normalizePath(
    message.docPath ||
      (firstUser ? topic.docPath : "") ||
      resolveSource(message.source, workspaceRoot),
  )
}

/**
 * Every passage question in `topics` that belongs to `docPath`, in the order it
 * was asked. A question without a passage (a follow-up typed in the composer)
 * never becomes a pin; a whole-document question only counts when the thread
 * was created from the Ask dialog.
 */
export function collectPins(topics, docPath, { workspaceRoot = "" } = {}) {
  const target = normalizePath(docPath)
  if (!target || !Array.isArray(topics)) return []

  const pins = []
  for (const topic of topics) {
    if (!topic || !Array.isArray(topic.messages)) continue
    let firstUser = true
    for (const message of topic.messages) {
      if (!message || message.role !== "user") continue
      const isFirstUser = firstUser
      firstUser = false

      const stored = sanitizeAnchor(message.anchor)
      const anchor =
        stored ??
        (message.excerpt || message.includeDoc
          ? { quote: message.excerpt || "", kind: "" }
          : null)
      if (!anchor) continue

      const quote = anchor.quote || message.excerpt || ""
      if (!quote && !message.includeDoc) continue

      const path = documentPathForMessage(message, topic, {
        firstUser: isFirstUser,
        workspaceRoot,
      })
      if (!path || path !== target) continue

      pins.push({
        id: message.id,
        topicId: topic.id,
        messageId: message.id,
        path,
        topicTitle: String(topic.title || "Conversation"),
        question: String(message.question || ""),
        quote,
        anchor: { ...anchor, quote },
        createdAt: Number(message.createdAt) || 0,
      })
    }
  }

  pins.sort((left, right) => left.createdAt - right.createdAt)
  return pins.map((pin, index) => ({ ...pin, ordinal: index + 1 }))
}
