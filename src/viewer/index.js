import { create, formatBytes, formatDate } from "../lib/dom.js"
import { icon, kindIcon } from "../lib/icons.js"
import { basename, fileKind, kindLabel, relativeTo } from "../lib/paths.js"
import { state } from "../state.js"
import { mountHtml } from "./html.js"
import { mountImage } from "./image.js"
import { mountMarkdown } from "./markdown.js"
import { mountOther } from "./other.js"
import { mountText } from "./text.js"

let context = null
let active = null
let openSequence = 0
const stage = () => document.querySelector("#viewer-stage")
const head = () => document.querySelector("#viewer-head")
const foot = () => document.querySelector("#viewer-foot")
const status = () => document.querySelector("#viewer-status")

export function initViewer(nextContext) {
  context = nextContext
}

function disposeActive() {
  active?.destroy?.()
  active = null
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

function renderHead(file, customActions) {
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
  host.replaceChildren(
    heading,
    create("div", { class: "doc-head-spacer" }),
    customActions,
    defaultActions(file),
  )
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
  renderHead(file, customActions)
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
