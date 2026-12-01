import { create } from "./lib/dom.js"
import { collectPins, documentPathForMessage, findQuoteOffset } from "./lib/anchors.js"
import { state } from "./state.js"

const BLOCK_SELECTOR =
  "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, figcaption, pre, dd, dt"

export function pinsForFile(path) {
  if (!path) return []
  return collectPins(state.topics, path, { workspaceRoot: state.workspace?.root ?? "" })
}

export function pinForMessage(topicId, messageId) {
  const topic = state.topics.find((item) => item.id === topicId)
  if (!topic || !Array.isArray(topic.messages)) return null
  const firstUserId = topic.messages.find((message) => message?.role === "user")?.id ?? null
  const message = topic.messages.find((item) => item?.id === messageId)
  if (!message || message.role !== "user") return null
  const path = documentPathForMessage(message, topic, {
    firstUser: message.id === firstUserId,
    workspaceRoot: state.workspace?.root ?? "",
  })
  if (!path) return null
  return (
    collectPins([topic], path, { workspaceRoot: state.workspace?.root ?? "" }).find(
      (pin) => pin.messageId === messageId,
    ) ?? null
  )
}

export function pinHeading(pin) {
  const question = String(pin.question || "").trim().replace(/\s+/g, " ")
  const heading = question || pin.topicTitle || "Conversation"
  return heading.length > 160 ? `${heading.slice(0, 157).trimEnd()}…` : heading
}

export function pinTooltip(pin) {
  const quote = String(pin.quote || "").replace(/\s+/g, " ").trim()
  const preview = quote.length > 140 ? `${quote.slice(0, 137).trimEnd()}…` : quote
  return [pinHeading(pin), preview ? `“${preview}”` : "", "Open this conversation"]
    .filter(Boolean)
    .join("\n")
}

export function createPinButton(pin, { className = "" } = {}) {
  const ordinal = Number(pin.ordinal) || 1
  const button = create(
    "button",
    {
      type: "button",
      class: `doc-pin ${className}`.trim(),
      title: pinTooltip(pin),
      "aria-label": `Open conversation ${ordinal}: ${pinHeading(pin)}`,
      dataset: { pinId: pin.id },
      text: String(ordinal),
    },
  )
  button.addEventListener("click", (event) => {
    event.preventDefault()
    event.stopPropagation()
    document.dispatchEvent(new CustomEvent("sidequest:selection-clear"))
    requestOpenConversation(pin.topicId, pin.messageId)
  })
  button.addEventListener("pointerdown", (event) => {
    // Keep the document's own drag/selection handlers from swallowing the
    // click when the pin sits inside a paragraph.
    event.stopPropagation()
  })
  return button
}

export function requestOpenConversation(topicId, messageId) {
  if (!topicId) return
  document.dispatchEvent(
    new CustomEvent("sidequest:open-conversation", {
      detail: { topicId, messageId },
    }),
  )
}

export function notifyPinsChanged() {
  document.dispatchEvent(new CustomEvent("sidequest:conversations-changed"))
}

export function flashPinElement(element) {
  if (!element) return
  element.scrollIntoView({ block: "center", behavior: "smooth" })
  element.classList.remove("is-pin-flash")
  void element.offsetWidth
  element.classList.add("is-pin-flash")
  window.setTimeout(() => element.classList.remove("is-pin-flash"), 1600)
}

function textMap(element) {
  if (!element) return { text: "", nodes: [] }
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.parentElement?.closest?.(".doc-pin")) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  const nodes = []
  let text = ""
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? ""
    if (!value) continue
    nodes.push({ node, start: text.length, end: text.length + value.length })
    text += value
  }
  return { text, nodes }
}

function pointAtOffset(map, offset) {
  if (!Number.isFinite(offset)) return null
  for (const entry of map.nodes) {
    if (offset >= entry.start && offset <= entry.end) {
      return { node: entry.node, offset: offset - entry.start }
    }
  }
  return null
}

function quoteNeedles(quote) {
  const needles = []
  const lines = String(quote).split(/\r?\n/)
  for (const line of lines.slice(0, 6)) {
    const clean = line.trim()
    if (clean.length >= 6 && !needles.includes(clean)) needles.push(clean)
  }
  if (!needles.includes(quote)) needles.push(quote)
  return needles
}

export function locateQuoteInDom(root, quote, preferredOffset = null) {
  const needle = String(quote || "").trim()
  if (!root || !needle) return null
  const needles = quoteNeedles(needle)

  if (Number.isFinite(preferredOffset)) {
    const map = textMap(root)
    const point = pointAtOffset(map, preferredOffset)
    if (point) {
      const windowText = map.text.slice(
        preferredOffset,
        preferredOffset + needle.length + 160,
      )
      for (const candidate of needles) {
        const hit = findQuoteOffset(windowText, candidate)
        if (!hit || hit.start > 24) continue
        return pointAtOffset(map, preferredOffset + hit.start)
      }
    }
  }

  for (const block of root.querySelectorAll(BLOCK_SELECTOR)) {
    if (block.closest(".doc-pin")) continue
    const map = textMap(block)
    if (!map.text.trim()) continue
    for (const candidate of needles) {
      const hit = findQuoteOffset(map.text, candidate)
      if (!hit) continue
      const point = pointAtOffset(map, hit.start)
      if (point) return point
    }
  }

  const map = textMap(root)
  for (const candidate of needles) {
    const hit = findQuoteOffset(map.text, candidate)
    if (!hit) continue
    const point = pointAtOffset(map, hit.start)
    if (point) return point
  }
  return null
}

export function insertPinAtPoint(point, pin) {
  if (!point?.node) return null
  const button = createPinButton(pin)
  const link = point.node.parentElement?.closest?.("a[href]")
  if (link?.parentNode) {
    link.insertAdjacentElement("afterend", button)
    return button
  }
  const range = document.createRange()
  try {
    range.setStart(point.node, point.offset)
    range.collapse(true)
    range.insertNode(button)
  } catch {
    return null
  }
  return button
}
