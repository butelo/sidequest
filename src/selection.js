import { create, copyText, debounce } from "./lib/dom.js"
import { icon } from "./lib/icons.js"
import { basename, fileKind } from "./lib/paths.js"
import { state } from "./state.js"

const MAX_EXCERPT = 12_000

let context = null
let current = null
let menuOpen = false

// True from the moment a drag starts inside the document until the pointer is
// released. The floating toolbar stays out of the way while it is set: if it
// appeared under the moving pointer it could steal the rest of the drag, and
// it would flash in and out as the selection grows.
let documentDrag = false

const toolbar = () => document.querySelector("#selection-toolbar")
const menu = () => document.querySelector("#context-menu")
const stage = () => document.querySelector("#viewer-stage")

export function initSelection(ctx) {
  context = ctx
  buildToolbar()
  bindStage()
  window.addEventListener("resize", hideAll)
  window.addEventListener("scroll", hideAll, true)
  document.addEventListener(
    "selectionchange",
    debounce(() => {
      if (menuOpen || documentDrag) return
      refresh()
    }, 120),
  )
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideAll()
  })
  document.addEventListener("sidequest:selection-changed", () => {
    if (!menuOpen && !documentDrag) refresh()
  })
  document.addEventListener("sidequest:selection-clear", hideAll)
  document.addEventListener("pointerdown", (event) => {
    if (event.target.closest("#selection-toolbar, #context-menu")) return
    if (!event.target.closest("#viewer-stage")) hideAll()
  })

  // While a drag starts in a document, make the surrounding app UI
  // unselectable so native selection cannot wander into the sidebar, footer
  // or composer. The selection itself is left exactly as the browser built it:
  // rewriting its endpoints after the fact (the old clamp) collapsed backwards
  // drags and edge selections into the wrong range in WebKit.
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.target.closest?.("#viewer-stage")) {
        if (event.target.closest?.(".doc-pin")) return
        documentDrag = true
        hideToolbar()
        document.documentElement.classList.add("selecting-document")
      }
    },
    true,
  )
  document.addEventListener("pointerup", finishDocumentDrag, true)
  document.addEventListener("pointercancel", finishDocumentDrag, true)
  window.addEventListener("blur", finishDocumentDrag)

  function finishDocumentDrag() {
    if (!documentDrag) {
      document.documentElement.classList.remove("selecting-document")
      return
    }
    documentDrag = false
    document.documentElement.classList.remove("selecting-document")
    setTimeout(refresh, 0)
  }
}

function buildToolbar() {
  const host = toolbar()
  host.replaceChildren()
  const ask = makeToolbarButton("sparkles", "Ask", () => openAsk("", current))
  const explain = makeToolbarButton("type", "Explain", () =>
    openAsk("Explain this passage in plain language.", current),
  )
  const meaning = makeToolbarButton("quote", "In context", () =>
    openAsk("What does this mean in the context of this document?", current),
  )
  const copy = makeToolbarButton("copy", "Copy", () => {
    const text = current?.text
    if (!text) return
    void copyText(text)
    context.toast("Copied the passage.")
    hideAll()
  })
  host.append(ask, explain, meaning, create("span", { class: "toolbar-sep" }), copy)
}

function makeToolbarButton(iconName, label, action) {
  const button = create(
    "button",
    {
      type: "button",
      onmousedown: (event) => event.preventDefault(),
      onclick: action,
    },
    icon(iconName),
    label,
  )
  return button
}

function bindStage() {
  stage().addEventListener("mouseup", (event) => {
    if (event.button !== 0) return
    setTimeout(refresh, 10)
  })
  stage().addEventListener("keyup", (event) => {
    if (event.key.startsWith("Arrow") || event.key === "Shift") refresh()
  })
  stage().addEventListener("scroll", hideAll, true)
  stage().addEventListener("contextmenu", onContextMenu)
}

function textOffsetIn(root, node, offset) {
  if (!root || node?.nodeType !== Node.TEXT_NODE) return null
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(candidate) {
      if (candidate.parentElement?.closest?.(".doc-pin")) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let total = 0
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (current === node) return total + offset
    total += current.nodeValue?.length ?? 0
  }
  return null
}

function getSelection() {
  const nativeSelection = window.getSelection()
  if (nativeSelection && !nativeSelection.isCollapsed && nativeSelection.rangeCount > 0) {
    const nativeRange = nativeSelection.getRangeAt(0)
    if (!stage().contains(nativeRange.commonAncestorContainer)) return null
  }
  const fromViewer = context.getActiveSelection?.()
  if (fromViewer?.text) {
    return { ...fromViewer, text: clip(fromViewer.text) }
  }
  const selection = nativeSelection
  if (!selection || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const startNode =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : range.startContainer
  if (!startNode || !stage().contains(startNode)) return null
  const text = selection.toString().replace(/\u00a0/g, " ").trim()
  if (text.length < 2) return null
  const viewer = stage()
  const insideViewer = (rect) => {
    if (!rect) return false
    const x = Math.min(window.innerWidth - 1, Math.max(0, rect.left + 1))
    const y = Math.min(window.innerHeight - 1, Math.max(0, rect.top + 1))
    const element = document.elementFromPoint(x, y)
    return Boolean(element && viewer.contains(element))
  }

  let rect = null
  // Anchor the toolbar to the active end of the selection (where the cursor
  // is), not the top of a tall multi-line selection.
  try {
    const caret = document.createRange()
    caret.setStart(selection.focusNode, selection.focusOffset)
    caret.collapse(true)
    const caretRect = caret.getBoundingClientRect()
    if (caretRect && (caretRect.top || caretRect.left) && insideViewer(caretRect)) {
      rect = {
        left: caretRect.left,
        top: caretRect.top,
        right: caretRect.left,
        bottom: caretRect.bottom,
        width: 0,
        height: caretRect.height,
      }
    }
  } catch {
    /* fall back to the last line inside the viewer */
  }

  if (!rect) {
    const rects = [...range.getClientRects()].filter(insideViewer)
    if (rects.length) {
      const last = rects[rects.length - 1]
      rect = {
        left: last.left,
        top: last.top,
        right: last.left,
        bottom: last.bottom,
        width: 0,
        height: last.height,
      }
    }
  }

  if (!rect) {
    let union = range.getBoundingClientRect()
    if (!union.width && !union.height) {
      const rects = range.getClientRects()
      union = rects[rects.length - 1] ?? union
    }
    if (!union) return null
    rect = union
  }

  const anchor = {
    quote: clip(text),
    kind: state.currentFile?.kind ?? "",
  }
  if (state.currentFile?.kind === "markdown") {
    const article = stage().querySelector(".doc-markdown")
    const offset = textOffsetIn(article, range.startContainer, range.startOffset)
    if (offset !== null) anchor.textOffset = offset
  }

  return { text: clip(text), rect, anchor }
}

function clip(text) {
  if (text.length <= MAX_EXCERPT) return text
  return `${text.slice(0, MAX_EXCERPT).trimEnd()}\n\n[Selection truncated to ${MAX_EXCERPT.toLocaleString()} characters.]`
}

function refresh() {
  if (!state.currentFile) {
    hideToolbar()
    return
  }
  const selection = getSelection()
  if (!selection) {
    hideToolbar()
    return
  }
  current = selection
  positionToolbar(selection.rect)
}

function positionToolbar(rect) {
  const host = toolbar()
  host.hidden = false
  const width = host.offsetWidth || 260
  const left = Math.min(
    window.innerWidth - width / 2 - 12,
    Math.max(width / 2 + 12, rect.left + rect.width / 2),
  )
  const below = rect.top < 64
  host.classList.toggle("below", below)
  host.style.left = `${left}px`
  host.style.top = `${below ? rect.bottom + 8 : rect.top}px`
}

function hideToolbar() {
  toolbar().hidden = true
  if (!menuOpen) current = null
}

function hideAll() {
  hideToolbar()
  hideMenu()
  current = null
}

function openAsk(question, selection = current) {
  if (!selection || !state.currentFile) return
  const file = state.currentFile
  context.openAsk({
    excerpt: selection.text,
    source: file.path,
    docPath: file.path,
    docName: file.name,
    question,
    anchor: selection.anchor ?? { quote: selection.text, kind: file.kind },
  })
  hideAll()
}

function onContextMenu(event) {
  if (!state.currentFile) return
  event.preventDefault()
  const selection = getSelection() ?? current
  if (selection) current = selection
  hideToolbar()
  showMenu(event.clientX, event.clientY, selection)
}

function showMenu(x, y, selection) {
  const host = menu()
  host.replaceChildren()
  const file = state.currentFile
  if (!file) return
  const kind = file.kind ?? fileKind(file.name)
  const supportsDocumentAsk = ["markdown", "text", "code", "html", "pdf"].includes(kind)

  if (selection?.text) {
    host.append(
      menuItem("sparkles", "Ask about this passage…", "↵", () => {
        openAsk("", selection)
      }),
      menuItem("type", "Explain this passage", "", () => {
        openAsk("Explain this passage in plain language.", selection)
      }),
      menuItem("quote", "What does this mean here?", "", () => {
        openAsk("What does this mean in the context of this document?", selection)
      }),
      create("div", { class: "menu-sep" }),
      menuItem("copy", "Copy passage", "", () => {
        void copyText(selection.text)
        context.toast("Copied the passage.")
        hideMenu()
      }),
    )
  }

  if (supportsDocumentAsk) {
    host.append(
      menuItem("book", "Ask about this document…", "", () => {
        context.openAsk({
          excerpt: "",
          source: file.path,
          docPath: file.path,
          docName: file.name,
          question: "",
          includeDoc: true,
          forceIncludeDoc: true,
          anchor: { quote: "", kind },
        })
        hideMenu()
      }),
    )
  }

  host.append(
    menuItem("file-text", `Copy file path`, "", () => {
      void copyText(file.path)
      context.toast("Copied the file path.")
      hideMenu()
    }),
  )

  host.hidden = false
  menuOpen = true
  requestAnimationFrame(() => {
    const rect = host.getBoundingClientRect()
    const left = Math.min(x, window.innerWidth - rect.width - 10)
    const top = Math.min(y, window.innerHeight - rect.height - 10)
    host.style.left = `${Math.max(8, left)}px`
    host.style.top = `${Math.max(8, top)}px`
  })
}

function menuItem(iconName, label, shortcut, action) {
  const button = create("button", { type: "button", role: "menuitem", onclick: action })
  button.append(icon(iconName), create("span", { text: label }))
  if (shortcut) button.append(create("span", { class: "menu-shortcut", text: shortcut }))
  return button
}

function hideMenu() {
  menuOpen = false
  menu().hidden = true
  menu().replaceChildren()
}

document.addEventListener("pointerdown", (event) => {
  if (menuOpen && !event.target.closest("#context-menu")) hideMenu()
})
