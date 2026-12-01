import { create } from "../lib/dom.js"
import { inTauri, readTextFile } from "../lib/fs.js"
import { icon } from "../lib/icons.js"
import { basename, dirname, fileKind, isWithin, joinPath, relativeTo } from "../lib/paths.js"
import { openAskDialog } from "../dialogs.js"
import { pinTooltip, requestOpenConversation } from "../pins.js"
import { mountText } from "./text.js"

const VIEWABLE = new Set(["html", "markdown", "text", "code", "image", "pdf"])

export async function mountHtml(container, file, ctx) {
  // The rendered view loads the page through the sandboxed protocol, so the
  // text itself is only needed for the source view and for the browser
  // preview, which has no native reader behind it. Read it lazily: pages such
  // as generated session exports run past the 8 MB the text reader allows and
  // still render perfectly well.
  let source = inTauri ? null : await readTextFile(file.path)
  let mode = "rendered"
  let rendered = null
  let sourceView = null
  let frame = null
  let session = null
  let latestSelection = null
  let destroyed = false
  let loadTimer = 0
  let pendingText = null

  const renderedHost = create("div", { class: "html-rendered" })
  const sourceHost = create("div", { class: "html-source" })
  container.append(renderedHost, sourceHost)
  sourceHost.hidden = true

  const segmented = create("div", {
    class: "segmented",
    role: "group",
    "aria-label": "HTML view",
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
  ctx.headerActions?.append(segmented)

  function updateSegmented() {
    renderedButton.setAttribute("aria-pressed", String(mode === "rendered"))
    sourceButton.setAttribute("aria-pressed", String(mode === "source"))
  }

  function clearSelection() {
    latestSelection = null
    document.dispatchEvent(new CustomEvent("sidequest:selection-clear"))
  }

  function adjustRect(rect) {
    if (!rect || !frame) return null
    const bounds = frame.getBoundingClientRect()
    return {
      left: bounds.left + rect.left,
      top: bounds.top + rect.top,
      right: bounds.left + rect.right,
      bottom: bounds.top + rect.bottom,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    }
  }

  function applySelection(text, rect, caret) {
    if (text && text.trim() && (caret || rect)) {
      latestSelection = { text: text.trim(), rect: adjustRect(caret || rect) }
    } else {
      latestSelection = null
    }
    document.dispatchEvent(new CustomEvent("sidequest:selection-changed"))
  }

  function postPins() {
    if (!frame || !session) return
    const pins = (ctx.pins ?? []).map((pin) => ({
      id: pin.id,
      ordinal: pin.ordinal,
      quote: pin.quote,
      title: pinTooltip(pin),
    }))
    try {
      frame.contentWindow.postMessage(
        { type: "sidequest:pins", token: session.session, pins },
        "*",
      )
    } catch {
      /* the frame may still be loading */
    }
  }

  function onMessage(event) {
    if (!frame || event.source !== frame.contentWindow) return
    const data = event.data
    if (!data || typeof data !== "object" || !session || data.token !== session.session) return

    if (data.type === "sidequest:selection") {
      applySelection(data.text, data.rect, data.caret)
      return
    }

    if (data.type === "sidequest:contextmenu") {
      applySelection(data.text, data.rect, data.caret)
      const bounds = frame.getBoundingClientRect()
      document.querySelector("#viewer-stage")?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: bounds.left + Number(data.x || 0),
          clientY: bounds.top + Number(data.y || 0),
        }),
      )
      return
    }

    if (data.type === "sidequest:ask") {
      applySelection(data.text, data.rect, data.caret)
      openAskDialog({
        excerpt: data.text?.trim() || "",
        source: file.path,
        docPath: file.path,
        docName: file.name,
        question: "",
        includeDoc: !data.text?.trim(),
        forceIncludeDoc: !data.text?.trim(),
        anchor: {
          quote: data.text?.trim() || "",
          kind: "html",
        },
      })
      return
    }

    if (data.type === "sidequest:pin") {
      const pin = (ctx.pins ?? []).find((item) => item.id === data.id)
      if (pin) {
        document.dispatchEvent(new CustomEvent("sidequest:selection-clear"))
        requestOpenConversation(pin.topicId, pin.messageId)
      }
      return
    }

    if (data.type === "sidequest:pin-missing") {
      ctx.toast?.("That passage could not be located in the page.", "info")
      return
    }

    if (data.type === "sidequest:link") {
      void handleLink(data.href)
      return
    }

    if (data.type === "sidequest:ready") {
      hideLoading()
      postPins()
      return
    }

    if (data.type === "sidequest:document-text") {
      if (pendingText) {
        clearTimeout(pendingText.timer)
        pendingText.resolve(data.text || source || "")
        pendingText = null
      }
      return
    }

    if (data.type === "sidequest:escape") {
      clearSelection()
      return
    }

    if (data.type === "sidequest:shortcut" && typeof data.key === "string") {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: data.key,
          metaKey: true,
          ctrlKey: true,
          bubbles: true,
        }),
      )
    }
  }

  window.addEventListener("message", onMessage)

  async function handleLink(href) {
    if (!href) return
    if (/^https?:/i.test(href) || /^mailto:/i.test(href)) {
      ctx.openLink(href)
      return
    }
    if (href.startsWith("//")) {
      ctx.openLink(`https:${href}`)
      return
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return

    let clean = href.split("#")[0].split("?")[0]
    try {
      clean = decodeURIComponent(clean)
    } catch {
      /* keep the raw value */
    }
    if (!clean) return
    const resolved = clean.startsWith("/")
      ? joinPath(ctx.root, clean.replace(/^\/+/, ""))
      : joinPath(dirname(file.path), clean)
    if (!isWithin(ctx.root, resolved)) {
      ctx.toast("That link points outside the open folder.", "error")
      return
    }
    const target = clean.endsWith("/") ? joinPath(resolved, "index.html") : resolved
    const kind = fileKind(target)
    if (VIEWABLE.has(kind)) {
      ctx.openFile({
        path: target,
        name: basename(target),
        kind,
        size: 0,
        modified: null,
      })
    } else {
      ctx.openExternally(target)
    }
  }

  function hideLoading() {
    clearTimeout(loadTimer)
    renderedHost.querySelector(".html-loading")?.remove()
  }

  function clearRendered() {
    frame = null
    session = null
    clearTimeout(loadTimer)
    renderedHost.replaceChildren()
    clearSelection()
  }

  async function createSession() {
    const { invoke } = await import("@tauri-apps/api/core")
    return invoke("open_html_session", { root: ctx.root })
  }

  async function ensureSource() {
    if (source === null) source = await readTextFile(file.path)
    return source
  }

  function browserDocument() {
    let html = source ?? ""
    if (file.path.startsWith("/__demo__/")) {
      const relative = relativeTo("/__demo__", file.path)
      const directory = dirname(relative)
      const base = new URL(
        `${import.meta.env.BASE_URL}demo/${directory ? `${directory}/` : ""}`,
        location.origin,
      ).href
      html = html.replace(/<head([^>]*)>/i, `<head$1><base href="${base}">`)
    }
    return html
  }

  function showRenderError(error) {
    const card = create("div", { class: "html-error" })
    card.append(
      create("span", { class: "viewer-error-icon" }, icon("alert")),
      create("h2", { text: "This page could not be rendered" }),
      create("p", { text: error?.message || "The HTML session could not be started." }),
      create(
        "button",
        {
          class: "button",
          type: "button",
          onclick: () => switchMode("source"),
        },
        icon("code"),
        "Show source",
      ),
    )
    renderedHost.replaceChildren(card)
    clearSelection()
  }

  async function renderRendered() {
    if (destroyed) return
    clearRendered()
    sourceView?.destroy()
    sourceView = null
    sourceHost.hidden = true
    renderedHost.hidden = false

    const notice = create("div", { class: "html-notice" })
    notice.append(
      create("span", { class: "html-notice-icon" }, icon("lock")),
      create("span", {
        class: "html-notice-text",
        text: inTauri
          ? "Sandboxed render · page scripts are isolated from Sidequest"
          : "Browser preview render · local assets may be limited",
      }),
    )
    const reloadButton = create(
      "button",
      {
        class: "button ghost small",
        type: "button",
        title: "Reload this page",
        onclick: () => void reload(),
      },
      icon("refresh"),
      "Reload",
    )
    notice.append(reloadButton)

    const wrap = create("div", { class: "html-frame-wrap" })
    const loading = create(
      "div",
      { class: "html-loading" },
      create("div", { class: "spinner" }),
      create("span", { text: "Rendering page…" }),
    )
    const iframe = create("iframe", {
      class: "html-frame",
      title: file.name,
      referrerpolicy: "no-referrer",
    })
    iframe.setAttribute("sandbox", inTauri ? "allow-scripts allow-same-origin" : "allow-scripts")
    frame = iframe
    renderedHost.append(notice, wrap)
    wrap.append(iframe, loading)

    iframe.addEventListener(
      "load",
      () => {
        hideLoading()
        postPins()
      },
      { once: true },
    )
    loadTimer = window.setTimeout(hideLoading, 5000)

    if (inTauri) {
      try {
        session = await createSession()
        if (destroyed) return
        const relative = relativeTo(ctx.root, file.path)
          .split(/[\\/]/)
          .map(encodeURIComponent)
          .join("/")
        iframe.src = `${session.base_url}${relative}`
      } catch (error) {
        showRenderError(error)
      }
    } else {
      try {
        await ensureSource()
      } catch (error) {
        if (destroyed) return
        showRenderError(error)
        return
      }
      if (destroyed) return
      iframe.srcdoc = browserDocument()
    }
  }

  function sourceError(error) {
    const card = create("div", { class: "html-error" })
    card.append(
      create("span", { class: "viewer-error-icon" }, icon("alert")),
      create("h2", { text: "Source view unavailable" }),
      create("p", { text: error?.message || "This page's source could not be read." }),
    )
    if (!ctx.isDemo) {
      card.append(
        create(
          "button",
          { class: "button", type: "button", onclick: () => ctx.openExternally(file.path) },
          icon("external"),
          "Open in default app",
        ),
      )
    }
    return card
  }

  async function renderSource() {
    renderedHost.hidden = true
    clearRendered()
    sourceHost.hidden = false
    sourceHost.replaceChildren()

    let text
    try {
      text = await ensureSource()
    } catch (error) {
      if (destroyed) return
      sourceHost.append(sourceError(error))
      return
    }
    if (destroyed || mode !== "source") return

    const host = create("div", { class: "html-source-inner" })
    sourceHost.append(host)
    sourceView = await mountText(
      host,
      { ...file, kind: "code" },
      { ...ctx, headerActions: null },
      { text, wrap: false, showWrap: false },
    )
  }

  async function reload() {
    // Drop the cached text so both modes read the file again on demand.
    source = null
    if (mode === "rendered") await renderRendered()
    else await renderSource()
  }

  function switchMode(next) {
    if (mode === next) return
    mode = next
    updateSegmented()
    if (mode === "rendered") void renderRendered()
    else void renderSource()
  }

  await renderRendered()

  return {
    getSelection() {
      if (mode === "source") return sourceView?.getSelection?.() ?? null
      return latestSelection
    },
    setPins(next = ctx.pins) {
      if (mode === "source") sourceView?.setPins?.(next)
      else postPins()
    },
    focusPin(pin) {
      if (mode === "source") return sourceView?.focusPin?.(pin) ?? false
      if (!frame || !session) return false
      try {
        frame.contentWindow.postMessage(
          { type: "sidequest:focus-pin", token: session.session, id: pin.id },
          "*",
        )
        return true
      } catch {
        return false
      }
    },
    async getDocumentText() {
      if (mode === "source" || !frame || !session) return source ?? ""
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingText = null
          resolve(source ?? "")
        }, 2000)
        pendingText = { resolve, timer }
        try {
          frame.contentWindow.postMessage(
            { type: "sidequest:request-document-text", token: session.session },
            "*",
          )
        } catch {
          clearTimeout(timer)
          pendingText = null
          resolve(source ?? "")
        }
      })
    },
    destroy() {
      destroyed = true
      window.removeEventListener("message", onMessage)
      clearRendered()
      sourceView?.destroy()
      container.replaceChildren()
    },
  }
}
