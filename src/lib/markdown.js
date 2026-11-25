import DOMPurify from "dompurify"
import hljs from "highlight.js/lib/common"
import { marked } from "marked"

marked.use({
  gfm: true,
  breaks: false,
  pedantic: false,
})

const SANITIZE_OPTIONS = {
  FORBID_TAGS: [
    "style",
    "form",
    "textarea",
    "select",
    "option",
    "button",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "video",
    "audio",
    "source",
    "track",
    "link",
    "meta",
    "base",
    "script",
  ],
  FORBID_ATTR: ["style", "srcset", "formaction", "ping", "autofocus", "contenteditable"],
  ALLOW_DATA_ATTR: false,
  USE_PROFILES: { html: true },
}

export function parseFrontmatter(text) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { body: text, meta: null }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!field) continue
    let value = field[2].trim()
    if (!value) continue
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    } else if (value.startsWith("[") && value.endsWith("]")) {
      value = value
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    }
    meta[field[1]] = value
  }
  if (!Object.keys(meta).length) return { body: text, meta: null }
  return { body: text.slice(match[0].length), meta }
}

function slugify(text) {
  return (
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 64) || "section"
  )
}

function decorateHeadings(container) {
  const used = new Map()
  for (const heading of container.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (heading.id) continue
    const base = slugify(heading.textContent || "section")
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    heading.id = count ? `${base}-${count + 1}` : base
  }
}

function decorateLinks(container) {
  for (const link of container.querySelectorAll("a[href]")) {
    link.removeAttribute("target")
    const href = link.getAttribute("href") ?? ""
    if (/^https?:/i.test(href)) {
      link.setAttribute("rel", "noreferrer noopener")
    }
  }
}

function decorateImages(container) {
  for (const image of container.querySelectorAll("img")) {
    image.removeAttribute("srcset")
    image.setAttribute("loading", "lazy")
    image.setAttribute("decoding", "async")
    image.setAttribute("referrerpolicy", "no-referrer")
    if (!image.hasAttribute("alt")) image.setAttribute("alt", "")
  }
}

function decorateInputs(container) {
  for (const input of [...container.querySelectorAll("input")]) {
    if (input.getAttribute("type") !== "checkbox") {
      input.remove()
      continue
    }
    input.setAttribute("disabled", "")
    input.removeAttribute("autofocus")
  }
}

function highlightCode(container) {
  for (const block of container.querySelectorAll("pre code")) {
    if (block.dataset.highlighted === "yes") continue
    try {
      hljs.highlightElement(block)
    } catch {
      /* leave the code unhighlighted */
    }
  }
}

export function markdownToHtml(text) {
  const { body, meta } = parseFrontmatter(String(text ?? ""))
  const raw = marked.parse(body, { async: false })
  const clean = DOMPurify.sanitize(raw, SANITIZE_OPTIONS)
  return { html: clean, meta, body }
}

export function renderMarkdown(container, text) {
  const { html, meta } = markdownToHtml(text)
  container.innerHTML = html
  decorateHeadings(container)
  decorateLinks(container)
  decorateImages(container)
  decorateInputs(container)
  highlightCode(container)
  return meta
}

export function metaChips(meta) {
  if (!meta) return []
  const chips = []
  const skip = new Set(["title", "subtitle", "description", "summary", "excerpt"])
  if (meta.date) chips.push({ label: "Date", value: String(meta.date) })
  if (meta.author) chips.push({ label: "Author", value: String(meta.author) })
  if (meta.tags) {
    const tags = Array.isArray(meta.tags) ? meta.tags : String(meta.tags).split(",")
    for (const tag of tags.slice(0, 5)) chips.push({ label: "Tag", value: String(tag).trim() })
  }
  for (const [key, value] of Object.entries(meta)) {
    if (skip.has(key) || ["date", "author", "tags"].includes(key)) continue
    if (Array.isArray(value) || typeof value === "object") continue
    chips.push({ label: key, value: String(value) })
    if (chips.length >= 7) break
  }
  return chips.slice(0, 7)
}

export function plainTextFromMarkdown(text) {
  const { body } = parseFrontmatter(String(text ?? ""))
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}
