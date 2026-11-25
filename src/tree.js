import { create, debounce } from "./lib/dom.js"
import { icon, kindIcon } from "./lib/icons.js"
import { dirname, fileKind, joinPath, relativeTo } from "./lib/paths.js"
import { listDirectory, searchFiles } from "./lib/fs.js"
import { state } from "./state.js"

let context = null
let searchSequence = 0

const treeEl = () => document.querySelector("#tree")
const resultsEl = () => document.querySelector("#search-results")
const emptyEl = () => document.querySelector("#sidebar-empty")
const countEl = () => document.querySelector("#tree-count")
const inputEl = () => document.querySelector("#file-search")

export function initTree(ctx) {
  context = ctx
  inputEl().addEventListener(
    "input",
    debounce(() => void runSearch(), 220),
  )
  inputEl().addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      inputEl().value = ""
      inputEl().blur()
      clearSearch()
    }
    if (event.key === "Enter") {
      void runSearch()
    }
  })
  document.querySelector("#show-hidden").addEventListener("click", () => {
    setHidden(!state.showHidden)
  })
  render()
}

function nodeIcon(entry, expanded) {
  if (entry.is_dir) {
    return create(
      "span",
      { class: "tree-file-icon kind-dir" },
      icon(expanded ? "folder-open" : "folder"),
    )
  }
  const kind = entry.kind ?? fileKind(entry.name)
  return create("span", { class: `tree-file-icon kind-${kind}` }, icon(kindIcon(kind)))
}

function makeRow(entry, depth, expanded) {
  const row = create("button", {
    class: `tree-row${state.currentFile?.path === entry.path ? " active" : ""}`,
    type: "button",
    role: "treeitem",
    title: entry.path,
    style: { paddingLeft: `${6 + depth * 13}px` },
    "aria-expanded": entry.is_dir ? String(expanded) : undefined,
  })
  if (entry.is_dir) {
    row.append(
      create("span", { class: "tree-chevron" }, icon("chevron-right")),
      nodeIcon(entry, expanded),
    )
  } else {
    row.append(create("span", { class: "tree-spacer" }), nodeIcon(entry, false))
  }
  row.append(create("span", { class: "tree-label", text: entry.name }))
  return row
}

function renderNode(entry, depth) {
  const expanded = entry.is_dir && state.expanded.has(entry.path)
  const node = create("div", {
    class: `tree-node${expanded ? " expanded" : ""}`,
    dataset: { path: entry.path },
    role: "none",
  })
  const row = makeRow(entry, depth, expanded)
  row.addEventListener("click", () => {
    if (entry.is_dir) void toggleDirectory(entry)
    else {
      void context.openFile(entry)
      if (window.innerWidth <= 1000) context.closeSidebar?.()
    }
  })
  node.append(row)

  if (expanded) {
    const children = state.tree.get(entry.path)
    const container = create("div", { class: "tree-children", role: "group" })
    if (children === undefined) {
      container.append(create("div", { class: "tree-status", text: "Loading…" }))
    } else if (!children.length) {
      container.append(create("div", { class: "tree-empty-dir", text: "Empty folder" }))
    } else {
      for (const child of children) container.append(renderNode(child, depth + 1))
    }
    node.append(container)
  }
  return node
}

export function render() {
  const tree = treeEl()
  const empty = emptyEl()
  if (!state.workspace) {
    tree.replaceChildren()
    empty.hidden = false
    countEl().textContent = ""
    return
  }
  empty.hidden = true
  const entries = state.tree.get(state.workspace.root)
  if (entries === undefined) {
    tree.replaceChildren(create("div", { class: "tree-status", text: "Reading folder…" }))
    return
  }
  if (!entries.length) {
    tree.replaceChildren(create("div", { class: "tree-empty-dir", text: "This folder is empty." }))
  } else {
    const fragment = document.createDocumentFragment()
    for (const entry of entries) fragment.append(renderNode(entry, 0))
    tree.replaceChildren(fragment)
  }
  const total = entries.length
  countEl().textContent = `${total} item${total === 1 ? "" : "s"}`
}

async function loadChildren(path) {
  const entries = await listDirectory(path, state.showHidden)
  state.tree.set(path, entries)
  return entries
}

export async function toggleDirectory(entry) {
  if (state.expanded.has(entry.path)) {
    state.expanded.delete(entry.path)
    render()
    return
  }
  state.expanded.add(entry.path)
  if (state.tree.has(entry.path)) {
    render()
    return
  }
  state.tree.set(entry.path, undefined)
  render()
  try {
    await loadChildren(entry.path)
  } catch (error) {
    state.tree.delete(entry.path)
    state.expanded.delete(entry.path)
    context.toast(error?.message || "Could not read that folder.", "error")
  }
  render()
}

export async function refresh({ collapse = true } = {}) {
  if (!state.workspace) return
  if (collapse) state.expanded = new Set()
  state.tree = new Map()
  render()
  try {
    await loadChildren(state.workspace.root)
  } catch (error) {
    state.tree.set(state.workspace.root, [])
    context.toast(error?.message || "Could not read the folder.", "error")
  }
  render()
}

export function setHidden(hidden) {
  state.showHidden = hidden
  const button = document.querySelector("#show-hidden")
  button.setAttribute("aria-pressed", String(hidden))
  state.tree = new Map()
  state.expanded = new Set()
  render()
  if (state.workspace) void refresh()
}

export function updateActive() {
  for (const row of treeEl().querySelectorAll(".tree-row.active")) row.classList.remove("active")
  if (!state.currentFile) return
  for (const row of treeEl().querySelectorAll(".tree-row")) {
    if (row.title === state.currentFile.path) {
      row.classList.add("active")
      break
    }
  }
}

export async function revealPath(path) {
  if (!state.workspace) return
  const relative = relativeTo(state.workspace.root, path)
  const parts = relative.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 1) return
  let current = state.workspace.root
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = joinPath(current, parts[index])
    if (!state.tree.has(current)) {
      try {
        await loadChildren(current)
      } catch {
        return
      }
    }
    state.expanded.add(current)
  }
  render()
  requestAnimationFrame(() => {
    const row = [...treeEl().querySelectorAll(".tree-row")].find((item) => item.title === path)
    row?.scrollIntoView({ block: "nearest" })
  })
}

async function runSearch() {
  const query = inputEl().value.trim()
  if (!state.workspace) return
  if (query.length < 2) {
    clearSearch()
    return
  }
  const sequence = ++searchSequence
  treeEl().hidden = true
  emptyEl().hidden = true
  resultsEl().hidden = false
  resultsEl().replaceChildren(create("div", { class: "tree-status", text: "Searching…" }))
  try {
    const results = await searchFiles(state.workspace.root, query, state.showHidden)
    if (sequence !== searchSequence) return
    renderResults(results, query)
  } catch (error) {
    if (sequence !== searchSequence) return
    resultsEl().replaceChildren(
      create("div", { class: "search-empty", text: error?.message || "Search failed." }),
    )
  }
}

function clearSearch() {
  searchSequence += 1
  resultsEl().hidden = true
  resultsEl().replaceChildren()
  treeEl().hidden = false
  emptyEl().hidden = Boolean(state.workspace)
  render()
}

function renderResults(results, query) {
  const host = resultsEl()
  if (!results.length) {
    host.replaceChildren(create("div", { class: "search-empty", text: `No files match “${query}”.` }))
    return
  }
  const fragment = document.createDocumentFragment()
  fragment.append(
    create("div", { class: "search-group-label", text: `${results.length} result${results.length === 1 ? "" : "s"}` }),
  )
  for (const entry of results) {
    const button = create("button", { class: "search-result", type: "button", title: entry.path })
    const kind = entry.is_dir ? "directory" : entry.kind ?? fileKind(entry.name)
    button.append(
      create(
        "span",
        { class: `tree-file-icon kind-${kind === "directory" ? "dir" : kind}` },
        icon(kindIcon(kind)),
      ),
      create(
        "span",
        { class: "search-result-text" },
        create("strong", { text: entry.name }),
        create("span", { text: dirname(relativeTo(state.workspace.root, entry.path)) || "Project root" }),
      ),
    )
    button.addEventListener("click", async () => {
      inputEl().value = ""
      clearSearch()
      if (entry.is_dir) {
        state.expanded.delete(entry.path)
        await toggleDirectory(entry)
        requestAnimationFrame(() => {
          const row = [...treeEl().querySelectorAll(".tree-row")].find(
            (item) => item.title === entry.path,
          )
          row?.scrollIntoView({ block: "nearest" })
        })
      } else {
        await context.openFile(entry)
        await revealPath(entry.path)
      }
    })
    fragment.append(button)
  }
  host.replaceChildren(fragment)
}

export function focusSearch() {
  inputEl().focus()
  inputEl().select()
}
