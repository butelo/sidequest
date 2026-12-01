import * as pdfjsLib from "pdfjs-dist"
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"
import { create, debounce } from "../lib/dom.js"
import { readBinaryFile } from "../lib/fs.js"
import { icon } from "../lib/icons.js"
import { createImageAttachmentFromCanvas } from "../lib/images.js"
import { startRegionCapture } from "../lib/region-capture.js"
import { createPinButton, flashPinElement } from "../pins.js"

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

const BASE = import.meta.env.BASE_URL || "/"
const CMAP_URL = `${BASE}pdfjs/cmaps/`
const STANDARD_FONTS_URL = `${BASE}pdfjs/standard_fonts/`

export async function mountPdf(container, file, ctx) {
  const data = await readBinaryFile(file.path)

  const loading = create("div", { class: "pdf-loading" })
  loading.append(
    create("div", { class: "spinner" }),
    create("span", { text: "Opening PDF…" }),
    create("span", { class: "muted tiny", text: file.name }),
  )
  container.append(loading)

  let doc
  try {
    const task = pdfjsLib.getDocument({
      data: new Uint8Array(data),
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      standardFontDataUrl: STANDARD_FONTS_URL,
      isEvalSupported: false,
      useSystemFonts: true,
    })
    task.onProgress = ({ loaded, total }) => {
      if (!total) return
      const percent = Math.min(99, Math.round((loaded / total) * 100))
      loading.querySelector("span")?.replaceChildren(document.createTextNode(`Opening PDF… ${percent}%`))
    }
    doc = await task.promise
  } catch (error) {
    loading.remove()
    const failure = create("div", { class: "pdf-error" })
    failure.append(
      create("strong", { text: "This PDF could not be opened." }),
      create("span", {
        text:
          error?.name === "PasswordException"
            ? "The document is password protected, which Sidequest does not support."
            : error?.message || "The file may be damaged or use an unsupported feature.",
      }),
    )
    container.append(failure)
    throw Object.assign(new Error("PDF could not be opened"), { handled: true })
  }

  loading.remove()
  const wrapper = create("div", { class: "pdf-view" })
  const toolbar = create("div", { class: "pdf-toolbar" })
  const previous = create(
    "button",
    { class: "icon-button tiny", type: "button", title: "Previous page", "aria-label": "Previous page" },
    icon("arrow-left"),
  )
  const pageInput = create("input", {
    class: "pdf-page-input",
    type: "number",
    min: "1",
    max: String(doc.numPages),
    value: "1",
    "aria-label": "Page number",
  })
  const pageTotal = create("span", { class: "pdf-page-sep", text: `/ ${doc.numPages}` })
  const next = create(
    "button",
    { class: "icon-button tiny", type: "button", title: "Next page", "aria-label": "Next page" },
    icon("arrow-right"),
  )
  const zoomOut = create(
    "button",
    { class: "icon-button tiny", type: "button", title: "Zoom out", "aria-label": "Zoom out" },
    icon("zoom-out"),
  )
  const zoomLabel = create("span", { class: "pdf-zoom-label", text: "100%" })
  const zoomIn = create(
    "button",
    { class: "icon-button tiny", type: "button", title: "Zoom in", "aria-label": "Zoom in" },
    icon("zoom-in"),
  )
  const fitButton = create("button", { class: "button ghost small", type: "button", text: "Fit width" })
  const divider = create("span", { class: "toolbar-divider" })
  const snapshotButton = create(
    "button",
    {
      class: "button ghost small",
      type: "button",
      title: "Drag over part of this page to send a snapshot to the companion",
      onclick: () => toggleCapture(),
    },
    icon("crop"),
    "Snapshot",
  )
  snapshotButton.setAttribute("aria-pressed", "false")
  const captureStatus = create("span", {
    class: "capture-status",
    role: "status",
    "aria-live": "polite",
    hidden: true,
  })

  toolbar.append(
    previous,
    pageInput,
    pageTotal,
    next,
    divider,
    zoomOut,
    zoomLabel,
    zoomIn,
    fitButton,
    create("span", { class: "toolbar-divider" }),
    snapshotButton,
    captureStatus,
  )

  const scroll = create("div", { class: "pdf-scroll" })
  const pageWrap = create("div", { class: "pdf-page-wrap" })
  scroll.append(pageWrap)
  wrapper.append(toolbar, scroll)
  container.append(wrapper)

  let pageNumber = 1
  let scale = 1
  let fit = true
  let renderSequence = 0
  let renderTask = null
  let textLayer = null
  let textCache = null
  let destroyed = false
  let lastWidth = 0
  let regionCapture = null
  let activePinLayer = null
  let pendingPinFocusId = null

  // PDF.js positions every text run as an absolutely positioned span, which
  // leaves blank gaps between the lines. WebKit resolves a drag that crosses
  // one of those gaps to the text layer element itself and jumps the focus to
  // the beginning of the page — the highlight flickers and the selection
  // inverts while the pointer keeps moving. A non-selectable block that covers
  // the layer for the duration of a drag gives those hits a stable target,
  // which is the same workaround PDF.js uses in its own viewer.
  //
  // The browser is still free to place the focus when the pointer leaves the
  // page, and WebKit then tends to anchor it on a random nearby line (a drag
  // past the bottom used to select the whole page backwards). While a drag
  // started on the text, the focus is therefore corrected to the closest text
  // position: the first or last run when the pointer is above or below the
  // page, the nearest run when it is off to one side.
  let selectingLayer = null
  let drag = null
  const selectionAbort = new AbortController()
  const { signal } = selectionAbort

  function layerSpans(layer) {
    return [...layer.querySelectorAll("span")].filter((span) => {
      const node = span.firstChild
      return node?.nodeType === Node.TEXT_NODE && node.nodeValue?.trim()
    })
  }

  function nearestCaret(layer, x, y) {
    let best = null
    for (const span of layerSpans(layer)) {
      const rect = span.getBoundingClientRect()
      const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
      // Vertical distance dominates so the focus follows the line the pointer
      // is closest to instead of jumping to a long line further away.
      const distance = dy * 4 + dx
      if (!best || distance < best.distance) best = { span, rect, distance }
    }
    if (!best) return null
    const { span, rect } = best
    const node = span.firstChild
    let offset = null
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      const caret = document.caretRangeFromPoint?.(x, y)
      if (caret?.startContainer === node) offset = caret.startOffset
    }
    if (offset === null) {
      if (x <= rect.left) offset = 0
      else if (x >= rect.right) offset = node.length
      else offset = Math.round(((x - rect.left) / Math.max(1, rect.width)) * node.length)
    }
    return { node, offset }
  }

  function layerBoundaries(layer) {
    let start = null
    let end = null
    let startKey = Infinity
    let endKey = -Infinity
    for (const span of layerSpans(layer)) {
      const rect = span.getBoundingClientRect()
      // Top-left for the first run, bottom-right for the last one. The numeric
      // key is only an ordering trick: vertical position wins, x breaks ties.
      const first = rect.top * 100_000 + rect.left
      const last = rect.bottom * 100_000 + rect.right
      if (first < startKey) {
        startKey = first
        start = span.firstChild
      }
      if (last > endKey) {
        endKey = last
        end = span.firstChild
      }
    }
    return {
      start: start ? { node: start, offset: 0 } : null,
      end: end ? { node: end, offset: end.length } : null,
    }
  }

  function repairSelection() {
    if (!drag?.anchor) return
    const selection = window.getSelection()
    if (!selection) return
    const range = selection.rangeCount ? selection.getRangeAt(0) : null
    const rect = drag.layer.getBoundingClientRect()
    let target = null
    if (drag.y < rect.top) target = drag.boundaries.start
    else if (drag.y > rect.bottom) target = drag.boundaries.end
    else {
      const focus = range ? selection.focusNode : null
      const focusInText = focus?.nodeType === Node.TEXT_NODE && drag.layer.contains(focus)
      const moved = Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 2
      // A drag that started on a word is left to the browser while the focus
      // stays on neighbouring text. Everything else — blank margins, gaps
      // between lines, a fast jump past the end of a line — is resolved here.
      if (!drag.owned && focusInText && (!range.collapsed || !moved)) return
      target = nearestCaret(drag.layer, drag.x, drag.y)
    }
    if (!target) return
    try {
      selection.setBaseAndExtent(drag.anchor.node, drag.anchor.offset, target.node, target.offset)
    } catch {
      /* leave the native selection alone */
    }
  }

  const endTextDrag = (event) => {
    if (!drag) {
      selectingLayer?.classList.remove("selecting")
      return
    }
    if (Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) {
      drag.x = event.clientX
      drag.y = event.clientY
    }
    repairSelection()
    drag = null
    selectingLayer?.classList.remove("selecting")
  }

  // If a release is lost outside the window, clear the drag state before the
  // next interaction so the end-of-content block cannot linger over the page.
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!drag || drag.layer.contains(event.target)) return
      drag = null
      selectingLayer?.classList.remove("selecting")
    },
    { signal, capture: true },
  )

  document.addEventListener(
    "pointermove",
    (event) => {
      if (!drag) return
      drag.x = event.clientX
      drag.y = event.clientY
      repairSelection()
    },
    { signal },
  )
  document.addEventListener(
    "selectionchange",
    () => {
      if (!drag || drag.anchor) return
      const selection = window.getSelection()
      const node = selection?.anchorNode
      if (selection?.rangeCount && node?.nodeType === Node.TEXT_NODE && drag.layer.contains(node)) {
        drag.anchor = { node, offset: selection.anchorOffset }
      }
    },
    { signal },
  )
  document.addEventListener("pointerup", endTextDrag, { signal })
  document.addEventListener("pointercancel", endTextDrag, { signal })
  window.addEventListener("blur", endTextDrag, { signal })

  function makeTextLayerDiv() {
    const div = create("div", { class: "textLayer" })
    div.addEventListener("pointerdown", (event) => {
      // Touch drags scroll the page; they must not start a selection. Touch
      // text selection is left to the platform's long-press gesture.
      if (event.button !== 0 || !event.isPrimary || event.pointerType !== "mouse") return
      const span = event.target.closest?.(".textLayer span")
      const onWord = Boolean(span?.firstChild?.nodeType === Node.TEXT_NODE)
      selectingLayer = div
      div.classList.add("selecting")
      drag = {
        layer: div,
        anchor: nearestCaret(div, event.clientX, event.clientY),
        owned: !onWord,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        boundaries: layerBoundaries(div),
      }
    })
    // A drag that does not start on a word is driven entirely here, so the
    // browser must not start (and fight over) a selection of its own.
    div.addEventListener("mousedown", (event) => {
      if (event.button === 0 && drag?.owned) event.preventDefault()
    })
    return div
  }

  function fitScaleFor(viewport) {
    const available = Math.max(240, scroll.clientWidth - 56)
    return Math.max(0.2, Math.min(4, available / viewport.width))
  }

  function updateToolbar() {
    pageInput.value = String(pageNumber)
    pageInput.max = String(doc.numPages)
    previous.disabled = pageNumber <= 1
    next.disabled = pageNumber >= doc.numPages
    zoomLabel.textContent = `${Math.round(scale * 100)}%`
    fitButton.setAttribute("aria-pressed", String(fit))
    snapshotButton.disabled =
      pageWrap.classList.contains("is-rendering") || !pageWrap.querySelector("canvas")
  }

  function cancelCapture() {
    regionCapture?.destroy()
    regionCapture = null
    snapshotButton.setAttribute("aria-pressed", "false")
    captureStatus.hidden = true
    captureStatus.textContent = ""
  }

  function toggleCapture() {
    if (regionCapture) {
      cancelCapture()
      return
    }
    const canvas = pageWrap.querySelector("canvas")
    if (!canvas) return
    snapshotButton.setAttribute("aria-pressed", "true")
    regionCapture = startRegionCapture(pageWrap, {
      onHint: (text) => {
        captureStatus.hidden = !text
        captureStatus.textContent = text
      },
      onCancel: (message) => {
        regionCapture = null
        snapshotButton.setAttribute("aria-pressed", "false")
        captureStatus.hidden = true
        captureStatus.textContent = ""
        if (message) ctx.toast?.(message, "info")
      },
      onSelect: (rectangle) => {
        regionCapture = null
        snapshotButton.setAttribute("aria-pressed", "false")
        captureStatus.hidden = false
        captureStatus.textContent = "Preparing snapshot…"
        void sendRegion(canvas, rectangle)
      },
    })
  }

  function applyPins() {
    if (!activePinLayer) return
    activePinLayer.replaceChildren()
    for (const pin of ctx.pins ?? []) {
      const anchor = pin.anchor ?? {}
      if (Number(anchor.page) !== pageNumber) continue
      if (!Number.isFinite(anchor.xPct) || !Number.isFinite(anchor.yPct)) continue
      const button = createPinButton(pin, { className: "is-pdf" })
      button.style.left = `${anchor.xPct * 100}%`
      button.style.top = `${anchor.yPct * 100}%`
      activePinLayer.append(button)
    }
  }

  function findPinButton(pinId) {
    if (!activePinLayer) return null
    const wanted = String(pinId)
    for (const node of activePinLayer.querySelectorAll(".doc-pin[data-pin-id]")) {
      if (node.dataset.pinId === wanted) return node
    }
    return null
  }

  function focusPin(pin) {
    const page = Number(pin.anchor?.page)
    if (Number.isInteger(page) && page >= 1 && page !== pageNumber) {
      pendingPinFocusId = pin.id
      goToPage(page)
      return true
    }
    const element = findPinButton(pin.id)
    if (!element) return false
    flashPinElement(element)
    return true
  }

  function pdfSelection() {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null
    const range = selection.getRangeAt(0)
    if (!pageWrap.contains(range.commonAncestorContainer)) return null
    const text = selection.toString().replace(/\u00a0/g, " ").trim()
    if (!text) return null

    const rects = [...range.getClientRects()].filter((rect) => rect.width || rect.height)
    const union = range.getBoundingClientRect()
    const first = rects[0] ?? union
    const last = rects[rects.length - 1] ?? union
    const pageRect = pageWrap.getBoundingClientRect()
    const clamp = (value) => Math.min(1, Math.max(0, value))
    return {
      text,
      anchor: {
        quote: text,
        kind: "pdf",
        page: pageNumber,
        xPct: clamp((first.left - pageRect.left) / Math.max(1, pageRect.width)),
        yPct: clamp((first.top - pageRect.top) / Math.max(1, pageRect.height)),
      },
      rect: {
        left: last.left,
        top: last.top,
        right: last.left,
        bottom: last.bottom,
        width: 0,
        height: last.height,
      },
    }
  }

  async function sendRegion(canvas, rectangle) {
    try {
      const scaleX = canvas.width / Math.max(1, pageWrap.clientWidth)
      const scaleY = canvas.height / Math.max(1, pageWrap.clientHeight)
      const sourceX = Math.max(0, Math.min(canvas.width - 1, Math.floor(rectangle.left * scaleX)))
      const sourceY = Math.max(0, Math.min(canvas.height - 1, Math.floor(rectangle.top * scaleY)))
      const sourceWidth = Math.max(
        1,
        Math.min(canvas.width - sourceX, Math.round(rectangle.width * scaleX)),
      )
      const sourceHeight = Math.max(
        1,
        Math.min(canvas.height - sourceY, Math.round(rectangle.height * scaleY)),
      )
      const crop = document.createElement("canvas")
      crop.width = sourceWidth
      crop.height = sourceHeight
      crop
        .getContext("2d")
        ?.drawImage(
          canvas,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          sourceWidth,
          sourceHeight,
        )
      const label = `${file.name.replace(/\.[^.]+$/, "")} page ${pageNumber} snapshot`
      const attachment = await createImageAttachmentFromCanvas(crop, label)
      if (!destroyed) ctx.attachImages?.([attachment])
    } catch (error) {
      if (!destroyed) ctx.toast?.(error?.message || "That snapshot could not be prepared.", "error")
    } finally {
      captureStatus.hidden = true
      captureStatus.textContent = ""
    }
  }

  async function renderPage() {
    const token = ++renderSequence
    cancelCapture()
    pageWrap.classList.add("is-rendering")
    snapshotButton.disabled = true
    drag = null
    selectingLayer = null
    try {
      renderTask?.cancel()
      textLayer?.cancel()
      const page = await doc.getPage(pageNumber)
      if (destroyed || token !== renderSequence) return
      const baseViewport = page.getViewport({ scale: 1 })
      if (fit) scale = fitScaleFor(baseViewport)
      const viewport = page.getViewport({ scale })
      const dpr = window.devicePixelRatio || 1

      const canvas = document.createElement("canvas")
      canvas.width = Math.floor(viewport.width * dpr)
      canvas.height = Math.floor(viewport.height * dpr)
      canvas.style.width = `${Math.floor(viewport.width)}px`
      canvas.style.height = `${Math.floor(viewport.height)}px`
      const context = canvas.getContext("2d", { alpha: false })
      context.fillStyle = "#ffffff"
      context.fillRect(0, 0, canvas.width, canvas.height)

      pageWrap.style.width = `${Math.floor(viewport.width)}px`
      pageWrap.style.height = `${Math.floor(viewport.height)}px`
      pageWrap.style.setProperty("--total-scale-factor", String(scale))
      pageWrap.style.setProperty("--scale-round-x", "1px")
      pageWrap.style.setProperty("--scale-round-y", "1px")

      const textLayerDiv = makeTextLayerDiv()
      const pinLayer = create("div", { class: "doc-pin-layer" })
      pageWrap.replaceChildren(canvas, textLayerDiv, pinLayer)
      activePinLayer = pinLayer
      applyPins()

      renderTask = page.render({
        canvasContext: context,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
      })
      await renderTask.promise
      if (destroyed || token !== renderSequence) return

      textLayer = new pdfjsLib.TextLayer({
        textContentSource: page.streamTextContent(),
        container: textLayerDiv,
        viewport,
      })
      await textLayer.render()
      if (destroyed || token !== renderSequence) return
      // Resting below the page, raised over it by `.selecting` while the
      // pointer is down so gaps between lines absorb the hit.
      textLayerDiv.append(create("div", { class: "endOfContent", "aria-hidden": "true" }))
      pageWrap.classList.remove("is-rendering")
      updateToolbar()
      const focusId = pendingPinFocusId
      pendingPinFocusId = null
      if (focusId !== null) {
        requestAnimationFrame(() => {
          const element = findPinButton(focusId)
          if (element) flashPinElement(element)
        })
      }
    } catch (error) {
      if (error?.name === "RenderingCancelledException") return
      if (destroyed || token !== renderSequence) return
      pageWrap.classList.remove("is-rendering")
      pageWrap.replaceChildren(
        create("div", {
          class: "pdf-error",
          text: `Page ${pageNumber} could not be rendered: ${error?.message ?? "unknown error"}`,
        }),
      )
    }
  }

  function goToPage(nextPage) {
    const target = Math.min(doc.numPages, Math.max(1, Number(nextPage) || 1))
    if (target === pageNumber) {
      updateToolbar()
      return
    }
    pageNumber = target
    scroll.scrollTop = 0
    updateToolbar()
    void renderPage()
  }

  previous.addEventListener("click", () => goToPage(pageNumber - 1))
  next.addEventListener("click", () => goToPage(pageNumber + 1))
  pageInput.addEventListener("change", () => goToPage(pageInput.value))
  pageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      goToPage(pageInput.value)
      pageInput.blur()
    }
  })
  zoomIn.addEventListener("click", () => {
    fit = false
    scale = Math.min(6, scale * 1.15)
    updateToolbar()
    void renderPage()
  })
  zoomOut.addEventListener("click", () => {
    fit = false
    scale = Math.max(0.2, scale / 1.15)
    updateToolbar()
    void renderPage()
  })
  fitButton.addEventListener("click", () => {
    fit = true
    void renderPage()
  })

  const onResize = debounce(() => {
    if (!fit) return
    const width = scroll.clientWidth
    if (Math.abs(width - lastWidth) < 3) return
    lastWidth = width
    void renderPage()
  }, 140)
  const observer = new ResizeObserver(onResize)
  observer.observe(scroll)
  lastWidth = scroll.clientWidth

  updateToolbar()
  await renderPage()

  return {
    getSelection() {
      return pdfSelection()
    },
    setPins() {
      applyPins()
    },
    focusPin,
    async getDocumentText() {
      if (textCache) return textCache
      const maxPages = Math.min(doc.numPages, 40)
      const parts = []
      for (let index = 1; index <= maxPages; index += 1) {
        const page = await doc.getPage(index)
        const content = await page.getTextContent()
        const text = content.items
          .map((item) => item.str ?? "")
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
        if (text) parts.push(`--- Page ${index} ---\n${text}`)
      }
      let combined = parts.join("\n\n")
      if (doc.numPages > maxPages) {
        combined += `\n\n[Only the first ${maxPages} of ${doc.numPages} pages were included.]`
      }
      textCache = combined
      return combined
    },
    destroy() {
      destroyed = true
      cancelCapture()
      selectionAbort.abort()
      observer.disconnect()
      renderTask?.cancel()
      textLayer?.cancel()
      doc.destroy?.()
    },
  }
}
