import { create } from "../lib/dom.js"
import { readBinaryFile, readTextFile } from "../lib/fs.js"
import { metaChips, renderMarkdown } from "../lib/markdown.js"
import { createPinButton, flashPinElement, insertPinAtPoint, locateQuoteInDom } from "../pins.js"
import {
  basename,
  dirname,
  fileKind,
  isWithin,
  joinPath,
  mimeFor,
} from "../lib/paths.js"
import { mountText } from "./text.js"

export async function mountMarkdown(container, file, ctx) {
  const text = await readTextFile(file.path)
  let mode = "rendered"
  let source = null
  let destroyed = false
  const objectUrls = []

  const renderedHost = create("div", { class: "doc-scroll markdown-scroll" })
  const sourceHost = create("div", { class: "markdown-source" })
  container.append(renderedHost, sourceHost)
  sourceHost.hidden = true

  function appendActions() {
    if (!ctx.headerActions) return
    const segmented = create("div", {
      class: "segmented",
      role: "group",
      "aria-label": "Markdown view",
    })
    const renderedButton = create("button", {
      type: "button",
      text: "Rendered",
      "aria-pressed": "true",
    })
    const sourceButton = create("button", {
      type: "button",
      text: "Source",
      "aria-pressed": "false",
    })
    renderedButton.addEventListener("click", () => switchMode("rendered"))
    sourceButton.addEventListener("click", () => switchMode("source"))
    segmented.append(renderedButton, sourceButton)
    ctx.headerActions.append(segmented)
    return {
      update() {
        renderedButton.setAttribute("aria-pressed", String(mode === "rendered"))
        sourceButton.setAttribute("aria-pressed", String(mode === "source"))
      },
    }
  }
  const actions = appendActions()

  function revokeImages() {
    for (const url of objectUrls.splice(0)) URL.revokeObjectURL(url)
  }

  async function hydrateImages(scope) {
    const images = [...scope.querySelectorAll("img")].filter((image) => !image.dataset.hydrated)
    await Promise.all(
      images.map(async (image) => {
        image.dataset.hydrated = "1"
        const src = image.getAttribute("src") ?? ""
        if (!src || /^(data:|https?:|blob:)/i.test(src)) return
        image.classList.add("img-loading")
        let clean = src.split("#")[0].split("?")[0]
        try {
          clean = decodeURIComponent(clean)
        } catch {
          /* keep raw */
        }
        const resolved = joinPath(dirname(file.path), clean)
        if (!isWithin(ctx.root, resolved) || fileKind(resolved) !== "image") {
          image.classList.remove("img-loading")
          image.alt = "Image outside this folder — not loaded"
          image.removeAttribute("src")
          image.style.height = "60px"
          return
        }
        try {
          const data = await readBinaryFile(resolved)
          if (destroyed) return
          const url = URL.createObjectURL(new Blob([data], { type: mimeFor(resolved) }))
          objectUrls.push(url)
          image.src = url
          image.addEventListener("load", () => image.classList.remove("img-loading"), { once: true })
          image.addEventListener(
            "error",
            () => {
              image.classList.remove("img-loading")
              image.alt = "Image could not be displayed"
              image.removeAttribute("src")
              image.style.height = "60px"
            },
            { once: true },
          )
        } catch {
          image.classList.remove("img-loading")
          image.alt = "Image could not be loaded"
          image.removeAttribute("src")
        }
      }),
    )
  }

  function clearPins() {
    for (const node of renderedHost.querySelectorAll(".doc-pin, .doc-pin-strip")) node.remove()
  }

  function renderPins(article) {
    clearPins()
    const unplaced = []
    for (const pin of ctx.pins ?? []) {
      const quote = pin.quote || pin.anchor?.quote || ""
      if (!quote) {
        unplaced.push(pin)
        continue
      }
      const point = locateQuoteInDom(article, quote, pin.anchor?.textOffset)
      if (!point || !insertPinAtPoint(point, pin)) {
        unplaced.push(pin)
        continue
      }
    }
    if (!unplaced.length) return
    const strip = create("div", { class: "doc-pin-strip" })
    strip.append(
      create("span", {
        class: "doc-pin-strip-label",
        text: "Conversations in this document",
      }),
    )
    for (const pin of unplaced) strip.append(createPinButton(pin))
    renderedHost.insertBefore(strip, article)
  }

  function renderRendered() {
    source?.destroy()
    source = null
    revokeImages()
    renderedHost.hidden = false
    sourceHost.hidden = true
    renderedHost.replaceChildren()

    const article = create("article", { class: "doc-markdown" })
    const meta = renderMarkdown(article, text)
    const chips = metaChips(meta)
    if (meta?.title && !article.querySelector("h1")) {
      article.prepend(create("h1", { text: String(meta.title) }))
    }
    if (chips.length) {
      const row = create("div", { class: "doc-frontmatter" })
      for (const chip of chips) {
        row.append(create("span", { class: "chip", text: chip.value, title: chip.label }))
      }
      renderedHost.append(row)
    }
    renderedHost.append(article)
    renderPins(article)
    void hydrateImages(article)
  }

  async function renderSource() {
    renderedHost.hidden = true
    sourceHost.hidden = false
    sourceHost.replaceChildren()
    const host = create("div", { class: "markdown-source-inner" })
    sourceHost.append(host)
    source = await mountText(
      host,
      { ...file, kind: "markdown" },
      { ...ctx, headerActions: null },
      { text, wrap: true, showWrap: false },
    )
  }

  function switchMode(next) {
    if (mode === next) return
    mode = next
    actions?.update()
    if (mode === "rendered") renderRendered()
    else void renderSource()
  }

  renderedHost.addEventListener("click", (event) => {
    if (event.target.closest?.(".doc-pin")) return
    const anchor = event.target.closest?.("a[href]")
    if (!anchor) return
    const href = anchor.getAttribute("href") ?? ""
    if (!href) return
    if (href.startsWith("#")) {
      event.preventDefault()
      const target = renderedHost.querySelector(`#${CSS.escape(href.slice(1))}`)
      target?.scrollIntoView({ behavior: "smooth", block: "start" })
      return
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      event.preventDefault()
      ctx.openLink(href)
      return
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      event.preventDefault()
      return
    }
    event.preventDefault()
    let clean = href.split("#")[0].split("?")[0]
    try {
      clean = decodeURIComponent(clean)
    } catch {
      /* keep raw */
    }
    const resolved = joinPath(dirname(file.path), clean)
    if (!isWithin(ctx.root, resolved)) {
      ctx.toast("That link points outside the open folder.", "error")
      return
    }
    const kind = fileKind(resolved)
    if (["markdown", "text", "code", "html", "image", "pdf"].includes(kind)) {
      ctx.openFile({ path: resolved, name: basename(resolved), kind, size: 0, modified: null })
    } else {
      ctx.openExternally(resolved)
    }
  })

  renderRendered()

  return {
    getSelection() {
      return source?.getSelection?.() ?? null
    },
    setPins() {
      if (mode === "rendered") {
        const article = renderedHost.querySelector(".doc-markdown")
        if (article) renderPins(article)
      } else {
        source?.setPins?.(ctx.pins)
      }
    },
    focusPin(pin) {
      if (mode === "source") return source?.focusPin?.(pin) ?? false
      const element = renderedHost.querySelector(
        `[data-pin-id="${CSS.escape(String(pin.id))}"]`,
      )
      if (!element) return false
      flashPinElement(element)
      return true
    },
    async getDocumentText() {
      return text
    },
    destroy() {
      destroyed = true
      source?.destroy()
      revokeImages()
      container.replaceChildren()
    },
  }
}
