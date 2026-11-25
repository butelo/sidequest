import { create } from "../lib/dom.js"
import { readBinaryFile } from "../lib/fs.js"
import { icon } from "../lib/icons.js"
import { createImageAttachment, createImageAttachmentFromCanvas } from "../lib/images.js"
import { parseTesseractTsv, recognizeImage } from "../lib/ocr.js"
import { mimeFor } from "../lib/paths.js"
import { startRegionCapture } from "../lib/region-capture.js"

const ocrCache = new Map()

export async function mountImage(container, file, ctx) {
  const data = await readBinaryFile(file.path)
  const blob = new Blob([data], { type: mimeFor(file.name) })
  const url = URL.createObjectURL(blob)
  const cacheKey = `${file.path}:${file.size || data.byteLength}:${file.modified || 0}`

  let ocr = ocrCache.get(cacheKey) ?? null
  let ocrVisible = Boolean(ocr)
  let ocrRunning = false
  let statusTimer = 0
  let destroyed = false
  let naturalWidth = 0
  let naturalHeight = 0
  let scale = 1
  let fit = true
  let zoomMode = "fit"
  let capture = null
  let capturing = false

  const wrapper = create("div", { class: "image-view" })
  const toolbar = create("div", { class: "image-toolbar" })
  const zoomOut = create(
    "button",
    { class: "icon-button tiny", type: "button", title: "Zoom out", "aria-label": "Zoom out" },
    icon("zoom-out"),
  )
  const zoomLabel = create("span", { class: "zoom-label", text: "100%" })
  const zoomIn = create(
    "button",
    { class: "icon-button tiny", type: "button", title: "Zoom in", "aria-label": "Zoom in" },
    icon("zoom-in"),
  )
  const fitButton = create("button", { class: "button ghost small", type: "button", text: "Fit" })
  const actualButton = create("button", {
    class: "button ghost small",
    type: "button",
    text: "Actual size",
  })
  const divider = create("span", { class: "toolbar-divider" })
  const captureButton = create(
    "button",
    {
      class: "button ghost small",
      type: "button",
      title: "Drag over part of the image to send just that region to the companion",
      onclick: () => toggleCapture(),
    },
    icon("crop"),
    "Snapshot",
  )
  captureButton.setAttribute("aria-pressed", "false")
  const sendButton = create(
    "button",
    {
      class: "button ghost small",
      type: "button",
      title: "Send this whole image to the companion",
      onclick: () => void sendWholeImage(),
    },
    icon("image"),
    "Send image",
  )
  const ocrDivider = create("span", { class: "toolbar-divider" })
  const ocrLabel = create("span", { text: "Extract text" })
  const ocrButton = create(
    "button",
    {
      class: "button ghost small",
      type: "button",
      title: "Recognize selectable text in this screenshot",
      onclick: () => void toggleOcr(),
    },
    icon("scan-text"),
    ocrLabel,
  )
  const ocrStatus = create("span", {
    class: "ocr-status",
    role: "status",
    "aria-live": "polite",
    hidden: true,
  })
  toolbar.append(
    zoomOut,
    zoomLabel,
    zoomIn,
    fitButton,
    actualButton,
    divider,
    captureButton,
    sendButton,
    ocrDivider,
    ocrButton,
    ocrStatus,
  )

  const scroll = create("div", { class: "image-scroll" })
  const canvas = create("div", { class: "image-canvas" })
  const stage = create("div", { class: "image-stage" })
  const image = create("img", { alt: file.name, draggable: false })
  image.src = url
  const ocrLayer = create("div", { class: "ocr-layer", hidden: true })
  const ocrWords = create("div", { class: "ocr-words" })
  ocrLayer.append(ocrWords)
  stage.append(image, ocrLayer)
  const loading = create("div", { class: "image-loading", text: "Loading image…" })
  canvas.append(stage)
  scroll.append(loading, canvas)
  wrapper.append(toolbar, scroll)
  container.append(wrapper)

  function updateOcrButton() {
    ocrButton.disabled = ocrRunning || !naturalWidth
    captureButton.disabled = !naturalWidth
    sendButton.disabled = !naturalWidth
    ocrButton.setAttribute(
      "aria-pressed",
      String(!ocrRunning && ocrVisible && Boolean(ocr)),
    )
    if (ocrRunning) {
      ocrLabel.textContent = "Reading…"
    } else if (ocr) {
      ocrLabel.textContent = ocrVisible ? "Hide text" : "Show text"
      ocrButton.title = ocrVisible
        ? "Hide the selectable OCR text layer"
        : "Show the selectable OCR text layer"
    } else {
      ocrLabel.textContent = "Extract text"
      ocrButton.title = "Recognize selectable text in this screenshot"
    }
  }

  function setOcrVisible(visible) {
    ocrVisible = Boolean(visible && ocr)
    ocrLayer.hidden = !ocrVisible
    updateOcrButton()
  }

  function render() {
    if (!naturalWidth) return
    const pixelWidth = Math.max(40, Math.round(naturalWidth * scale))
    image.style.width = `${pixelWidth}px`
    image.style.height = "auto"
    stage.style.width = `${pixelWidth}px`
    if (ocrWords.childElementCount) {
      ocrWords.style.transform = `scale(${pixelWidth / naturalWidth})`
    }
    zoomLabel.textContent = `${Math.round(scale * 100)}%`
    fitButton.setAttribute("aria-pressed", String(zoomMode === "fit"))
    actualButton.setAttribute("aria-pressed", String(zoomMode === "actual"))
  }

  function buildOcrLayer() {
    if (!ocr || !naturalWidth || !naturalHeight) return
    ocrWords.replaceChildren()
    ocrWords.style.width = `${naturalWidth}px`
    ocrWords.style.height = `${naturalHeight}px`
    for (const word of ocr.words) {
      const span = document.createElement("span")
      span.className = "ocr-word"
      span.textContent = `${word.text} `
      span.style.left = `${word.left}px`
      span.style.top = `${word.top}px`
      span.style.fontSize = `${Math.max(7, word.height * 0.9)}px`
      span.style.lineHeight = `${Math.max(7, word.height)}px`
      ocrWords.append(span)
    }
    requestAnimationFrame(() => {
      if (destroyed) return
      const spans = [...ocrWords.children]
      for (const [index, span] of spans.entries()) {
        const word = ocr.words[index]
        if (!word) continue
        const measured = span.offsetWidth
        if (!measured) continue
        const difference = word.width - measured
        const spacing = Math.max(
          -word.height * 0.45,
          Math.min(word.height * 0.7, difference / Math.max(1, word.text.length)),
        )
        span.style.letterSpacing = `${spacing}px`
      }
      render()
    })
  }

  function fitScale() {
    if (!naturalWidth) return 1
    const available = scroll.clientWidth - 56
    return Math.min(1, Math.max(0.05, available / naturalWidth))
  }

  function applyFit() {
    fit = true
    zoomMode = "fit"
    scale = fitScale()
    render()
  }

  function updateStatus(text) {
    clearTimeout(statusTimer)
    if (!text) {
      ocrStatus.hidden = true
      ocrStatus.textContent = ""
      return
    }
    ocrStatus.hidden = false
    ocrStatus.textContent = text
  }

  async function toggleOcr() {
    if (ocrRunning) return
    if (ocr) {
      setOcrVisible(!ocrVisible)
      return
    }
    ocrRunning = true
    updateOcrButton()
    updateStatus("Loading OCR engine…")
    try {
      const result = await recognizeImage(blob, (message) => {
        if (destroyed) return
        updateStatus(
          message.status === "recognizing text"
            ? `Reading text… ${Math.round((message.progress || 0) * 100)}%`
            : "Loading OCR engine…",
        )
      })
      if (destroyed) return
      const parsed = parseTesseractTsv(result?.data?.tsv, result?.data?.text)
      ocrCache.set(cacheKey, parsed)
      if (!parsed.words.length) {
        updateStatus("No selectable text found.")
        statusTimer = window.setTimeout(() => updateStatus(""), 4000)
        ctx.toast("No selectable text was found in this image.", "info")
        return
      }
      ocr = parsed
      buildOcrLayer()
      setOcrVisible(true)
      updateStatus("")
      ctx.toast(`Text layer ready — ${parsed.words.length} words.`, "success")
    } catch (error) {
      updateStatus("")
      ctx.toast(`OCR failed: ${error?.message || error}`, "error")
    } finally {
      ocrRunning = false
      updateOcrButton()
    }
  }

  function stopCapture() {
    capture?.destroy()
    capture = null
    if (capturing) {
      capturing = false
      captureButton.setAttribute("aria-pressed", "false")
      updateStatus("")
    }
  }

  function toggleCapture() {
    if (capturing) {
      stopCapture()
      return
    }
    if (!naturalWidth) return
    capturing = true
    captureButton.setAttribute("aria-pressed", "true")
    capture = startRegionCapture(stage, {
      onHint: (text) => updateStatus(text),
      onCancel: (message) => {
        capturing = false
        capture = null
        captureButton.setAttribute("aria-pressed", "false")
        if (message) ctx.toast?.(message, "info")
      },
      onSelect: (rectangle) => {
        capturing = false
        capture = null
        captureButton.setAttribute("aria-pressed", "false")
        updateStatus("Preparing snapshot…")
        void sendRegion(rectangle)
      },
    })
  }

  async function sendRegion(rectangle) {
    try {
      const ratio = naturalWidth / Math.max(1, stage.clientWidth)
      const sourceX = Math.max(0, Math.min(naturalWidth - 1, Math.floor(rectangle.left * ratio)))
      const sourceY = Math.max(0, Math.min(naturalHeight - 1, Math.floor(rectangle.top * ratio)))
      const sourceWidth = Math.max(
        1,
        Math.min(naturalWidth - sourceX, Math.round(rectangle.width * ratio)),
      )
      const sourceHeight = Math.max(
        1,
        Math.min(naturalHeight - sourceY, Math.round(rectangle.height * ratio)),
      )
      const canvas = document.createElement("canvas")
      canvas.width = sourceWidth
      canvas.height = sourceHeight
      const drawing = canvas.getContext("2d")
      drawing?.drawImage(
        image,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        sourceWidth,
        sourceHeight,
      )
      const label = `${file.name.replace(/\.[^.]+$/, "")} snapshot`
      const attachment = await createImageAttachmentFromCanvas(canvas, label)
      if (destroyed) return
      ctx.attachImages?.([attachment])
    } catch (error) {
      if (!destroyed) ctx.toast?.(error?.message || "That snapshot could not be prepared.", "error")
    } finally {
      updateStatus("")
    }
  }

  async function sendWholeImage() {
    if (!naturalWidth) return
    updateStatus("Preparing image…")
    try {
      const attachment = await createImageAttachment(blob, file.name)
      if (destroyed) return
      ctx.attachImages?.([attachment])
    } catch (error) {
      if (!destroyed) ctx.toast?.(error?.message || "That image could not be attached.", "error")
    } finally {
      updateStatus("")
    }
  }

  image.addEventListener("load", () => {
    naturalWidth = image.naturalWidth || 800
    naturalHeight = image.naturalHeight || 600
    image.style.aspectRatio = `${naturalWidth} / ${naturalHeight}`
    loading.remove()
    applyFit()
    updateOcrButton()
    if (ocr) {
      buildOcrLayer()
      setOcrVisible(true)
    }
  })
  image.addEventListener("error", () => {
    loading.textContent = "This image could not be displayed."
    image.remove()
  })

  zoomIn.addEventListener("click", () => {
    fit = false
    zoomMode = "custom"
    scale = Math.min(8, scale * 1.25)
    render()
  })
  zoomOut.addEventListener("click", () => {
    fit = false
    zoomMode = "custom"
    scale = Math.max(0.05, scale / 1.25)
    render()
  })
  fitButton.addEventListener("click", applyFit)
  actualButton.addEventListener("click", () => {
    fit = false
    zoomMode = "actual"
    scale = 1
    render()
  })

  scroll.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      fit = false
      zoomMode = "custom"
      scale = Math.min(8, Math.max(0.05, scale * (event.deltaY < 0 ? 1.12 : 1 / 1.12)))
      render()
    },
    { passive: false },
  )

  const observer = new ResizeObserver(() => {
    if (fit) {
      scale = fitScale()
      render()
    }
  })
  observer.observe(scroll)

  return {
    async getDocumentText() {
      return ocr?.text?.trim() || null
    },
    destroy() {
      destroyed = true
      stopCapture()
      clearTimeout(statusTimer)
      observer.disconnect()
      URL.revokeObjectURL(url)
    },
  }
}
