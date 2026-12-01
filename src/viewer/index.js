import { create, formatBytes, formatDate } from "../lib/dom.js"
import { icon, kindIcon } from "../lib/icons.js"
import { basename, fileKind, kindLabel, normalizePath, relativeTo } from "../lib/paths.js"
import { state } from "../state.js"
import {
  flashPinElement,
  pinForMessage,
  pinHeading,
  pinTooltip,
  pinsForFile,
  requestOpenConversation,
} from "../pins.js"
import { mountHtml } from "./html.js"
import { mountImage } from "./image.js"
import { mountMarkdown } from "./markdown.js"
import { mountOther } from "./other.js"
import { mountText } from "./text.js"

let context = null
let active = null
let activeContext = null
let openPinPopover = null
let openSequence = 0
const stage = () => document.querySelector("#viewer-stage")
const head = () => document.querySelector("#viewer-head")
const foot = () => document.querySelector("#viewer-foot")
const status = () => document.querySelector("#viewer-status")

export function initViewer(nextContext) {
  context = nextContext
  document.addEventListener("sidequest:conversations-changed", refreshPins)
  document.addEventListener("sidequest:show-pin", (event) => {
    void revealPin(event.detail ?? {})
  })
  document.addEventListener("pointerdown", (event) => {
    if (openPinPopover && !event.target.closest?.(".pin-action")) closePinPopover()
  })
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePinPopover()
  })
}

function disposeActive() {
  active?.destroy?.()
  active = null
  activeContext = null
  closePinPopover()
}

function loadingState(file) {
  return create(
    "div",
    { class: "viewer-loading" },
    create("div", { class: "spinner" }),
    create("span", { text: `Opening ${file.name}…` }),
  )
}

function renderError(file, error) {
  const card = create("div", { class: "viewer-error-card" })
  card.append(
    create("span", { class: "viewer-error-icon" }, icon("alert")),
    create("h2", { text: "This file could not be opened" }),
    create("p", { text: error?.message || "An unexpected error occurred." }),
  )
  const actions = create("div", { class: "viewer-error-actions" })
  actions.append(
    create(
      "button",
      {
        class: "button",
        type: "button",
        onclick: () => void openFile(file),
      },
      icon("refresh"),
      "Try again",
    ),
  )
  if (!state.workspace?.isDemo) {
    actions.append(
      create(
        "button",
        {
          class: "button ghost",
          type: "button",
          onclick: () => context.openExternally(file.path),
        },
        icon("external"),
        "Open in default app",
      ),
    )
  }
  card.append(actions)
  return create("div", { class: "viewer-error" }, card)
}

function defaultActions(file) {
  const actions = create("div", { class: "doc-actions" })
  actions.append(
    create(
      "button",
      {
        class: "icon-button tiny",
        type: "button",
        title: "Copy file path",
        "aria-label": "Copy file path",
        onclick: () => context.copyPath(file.path),
      },
      icon("copy"),
    ),
  )
  if (!state.workspace?.isDemo) {
    actions.append(
      create(
        "button",
        {
          class: "icon-button tiny",
          type: "button",
          title: "Reveal in file manager",
          "aria-label": "Reveal in file manager",
          onclick: () => context.reveal(file.path),
        },
        icon("locate"),
      ),
    )
  }
  actions.append(
    create(
      "button",
      {
        class: "icon-button tiny",
        type: "button",
        title: "Open in default app",
        "aria-label": "Open in default app",
        onclick: () => context.openExternally(file.path),
      },
      icon("external"),
    ),
  )
  return actions
}

function clipText(text, limit = 150) {
  const clean = String(text || "").replace(/\s+/g, " ").trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean
}

function closePinPopover() {
  if (!openPinPopover) return
  openPinPopover.popover.hidden = true
  openPinPopover.button.setAttribute("aria-expanded", "false")
  openPinPopover = null
}

function pinPreview(pin) {
  const quote = pin.quote ? clipText(pin.quote) : "Whole document"
  return pin.anchor?.page ? `Page ${pin.anchor.page} · ${quote}` : quote
}

function renderPinAction(host, file, pins) {
  closePinPopover()
  host.replaceChildren()
  host.hidden = pins.length === 0
  if (!pins.length) return

  const button = create(
    "button",
    {
      class: "button ghost small doc-pins-toggle",
      type: "button",
      title: "Conversations anchored in this document",
      "aria-label": `${pins.length} anchored conversation${pins.length === 1 ? "" : "s"}`,
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
    },
    icon("message"),
    create("span", { text: String(pins.length) }),
  )

  const popover = create("div", {
    class: "pin-popover",
    role: "dialog",
    "aria-label": `Conversations in ${file.name}`,
    hidden: true,
  })
  popover.append(
    create(
      "div",
      { class: "pin-popover-head" },
      create("strong", { text: "Conversations here" }),
      create("span", { class: "muted tiny", text: file.name }),
    ),
  )
  const list = create("div", { class: "pin-list" })
  for (const pin of pins) {
    const item = create(
      "button",
      {
        class: "pin-item",
        type: "button",
        title: pinTooltip(pin),
        onclick: () => {
          requestOpenConversation(pin.topicId, pin.messageId)
          closePinPopover()
        },
      },
      create("span", { class: "doc-pin is-static", text: String(pin.ordinal) }),
      create(
        "span",
        { class: "pin-item-body" },
        create("strong", { text: pinHeading(pin) }),
        create("span", {
          class: "pin-item-quote",
          text: pinPreview(pin),
        }),
      ),
    )
    list.append(item)
  }
  popover.append(list)

  button.addEventListener("click", (event) => {
    event.stopPropagation()
    const wasOpen = !popover.hidden
    closePinPopover()
    if (wasOpen) return
    popover.hidden = false
    button.setAttribute("aria-expanded", "true")
    openPinPopover = { popover, button }
  })

  host.append(button, popover)
}

function renderHead(file, customActions, pins) {
  const host = head()
  const relative = state.workspace ? relativeTo(state.workspace.root, file.path) : file.name
  const heading = create(
    "div",
    { class: "doc-heading" },
    create("span", { class: `tree-file-icon kind-${file.kind}` }, icon(kindIcon(file.kind))),
    create(
      "div",
      { class: "doc-title" },
      create("strong", { text: file.name }),
      create("span", { text: relative }),
    ),
    create("span", { class: "doc-badge", text: kindLabel(file.kind) }),
  )
  const pinAction = create("div", { class: "pin-action" })
  renderPinAction(pinAction, file, pins)
  host.replaceChildren(
    heading,
    create("div", { class: "doc-head-spacer" }),
    pinAction,
    customActions,
    defaultActions(file),
  )
}

function refreshPins() {
  if (!state.currentFile || !activeContext) return
  const pins = pinsForFile(state.currentFile.path)
  activeContext.pins = pins
  const host = head().querySelector(".pin-action")
  if (host) renderPinAction(host, state.currentFile, pins)
  active?.setPins?.(pins)
}

function findPinButton(pinId) {
  const wanted = String(pinId)
  for (const node of stage().querySelectorAll(".doc-pin[data-pin-id]")) {
    if (node.dataset.pinId === wanted && node.getClientRects().length) return node
  }
  return null
}

function focusActivePin(pin) {
  closePinPopover()
  if (active?.focusPin?.(pin)) return
  requestAnimationFrame(() => {
    const element = findPinButton(pin.id)
    if (element) {
      flashPinElement(element)
      return
    }
    context.toast?.("That passage could not be located in the document.", "info")
  })
}

async function revealPin({ topicId, messageId } = {}) {
  if (!topicId || !messageId) return
  const pin = pinForMessage(topicId, messageId)
  if (!pin?.path) {
    context.toast?.("This question is not anchored to a passage.", "info")
    return
  }

  const target = normalizePath(pin.path)
  if (!state.currentFile || normalizePath(state.currentFile.path) !== target) {
    const file = {
      path: pin.path,
      name: basename(pin.path),
      kind: fileKind(pin.path),
      size: 0,
      modified: null,
    }
    try {
      await openFile(file)
    } catch {
      /* openFile renders its own error state */
    }
  }

  if (!active || !state.currentFile || normalizePath(state.currentFile.path) !== target) {
    context.toast?.("That document could not be opened.", "error")
    return
  }
  focusActivePin(pin)
}

function renderStatus(file) {
  const footEl = foot()
  footEl.hidden = false
  const details = [kindLabel(file.kind)]
  if (file.size) details.push(formatBytes(file.size))
  if (file.modified) details.push(`Modified ${formatDate(file.modified)}`)
  status().textContent = details.join(" · ")
}

function rendererFor(kind) {
  switch (kind) {
    case "markdown":
      return mountMarkdown
    case "html":
      return mountHtml
    case "image":
      return mountImage
    case "pdf":
      return (container, file, ctx) => import("./pdf.js").then((module) => module.mountPdf(container, file, ctx))
    case "text":
    case "code":
      return mountText
    default:
      return mountOther
  }
}

export async function openFile(entry) {
  if (!entry?.path || !context) return
  const token = ++openSequence
  disposeActive()
  const stageEl = stage()
  const kind = entry.kind ?? fileKind(entry.name ?? basename(entry.path))
  const file = {
    ...entry,
    name: entry.name ?? basename(entry.path),
    kind,
    size: Number(entry.size) || 0,
    modified: entry.modified ?? null,
  }
  state.currentFile = file
  const customActions = create("div", { class: "doc-actions" })
  const pins = pinsForFile(file.path)
  renderHead(file, customActions, pins)
  stageEl.replaceChildren(loadingState(file))
  renderStatus(file)
  document.title = `${file.name} — Sidequest`
  context.onOpened?.(file)

  const ctx = {
    root: state.workspace?.root ?? "",
    isDemo: Boolean(state.workspace?.isDemo),
    toast: context.toast,
    openLink: context.openLink,
    openExternally: context.openExternally,
    reveal: context.reveal,
    openFile,
    headerActions: customActions,
    attachImages: context.attachImages,
    pins,
  }

  try {
    const mount = rendererFor(kind)
    const renderer = await mount(stageEl, file, ctx)
    stageEl.querySelector(".viewer-loading")?.remove()
    if (token !== openSequence) {
      renderer?.destroy?.()
      return
    }
    disposeActive()
    active = renderer
    activeContext = ctx
  } catch (error) {
    if (token !== openSequence) return
    if (error?.handled) {
      stageEl.querySelector(".viewer-loading")?.remove()
      return
    }
    stageEl.replaceChildren(renderError(file, error))
  }
}

export function showWelcomePage() {
  openSequence += 1
  disposeActive()
  state.currentFile = null
  head().replaceChildren()
  stage().replaceChildren()
  foot().hidden = true
  status().textContent = ""
  document.title = "Sidequest"
  context?.onClosed?.()
}

export function getDocumentText() {
  return active?.getDocumentText?.() ?? null
}

export function getActiveSelection() {
  return active?.getSelection?.() ?? null
}

export function destroyViewer() {
  disposeActive()
}
