import { invoke } from "@tauri-apps/api/core"
import { inTauri } from "./env.js"
import { basename, dirname, fileKind, normalizePath, relativeTo } from "./paths.js"

export { inTauri }

const DEMO_ROOT = "/__demo__"
const DEMO_BASE = `${import.meta.env.BASE_URL}demo/`
const RECENT_KEY = "sidequest:recent:v1"
const TOPICS_PREFIX = "sidequest:topics:v1:"

let demoManifestPromise = null

async function loadDemoManifest() {
  if (!demoManifestPromise) {
    demoManifestPromise = fetch(`${DEMO_BASE}index.json`)
      .then((response) => {
        if (!response.ok) throw new Error("The demo project is not available.")
        return response.json()
      })
      .then((manifest) => buildDemoIndex(manifest))
      .catch((error) => {
        demoManifestPromise = null
        throw error
      })
  }
  return demoManifestPromise
}

function buildDemoIndex(manifest) {
  const files = (manifest.files ?? [])
    .map((file) => {
      const path = normalizePath(file.path)
      return { path, size: Number(file.size) || 0, modified: file.modified ?? null }
    })
    .filter((file) => file.path)
  const directories = new Set([""])
  for (const file of files) {
    let parent = dirname(file.path)
    while (parent && !directories.has(parent)) {
      directories.add(parent)
      parent = dirname(parent)
    }
  }
  return { name: manifest.name || "Demo project", files, directories }
}

function demoUrl(relativePath) {
  const encoded = relativePath.split("/").map(encodeURIComponent).join("/")
  return `${DEMO_BASE}${encoded}`
}

function demoEntry(relativePath, { isDir, size = 0, modified = null }) {
  return {
    name: basename(relativePath),
    path: normalizePath(`${DEMO_ROOT}/${relativePath}`),
    is_dir: isDir,
    size,
    modified,
    hidden: basename(relativePath).startsWith("."),
    kind: isDir ? "directory" : fileKind(basename(relativePath)),
  }
}

async function listDemoDirectory(path, showHidden) {
  const manifest = await loadDemoManifest()
  const relative = relativeTo(DEMO_ROOT, normalizePath(path))
  const entries = []
  for (const directory of manifest.directories) {
    if (!directory || dirname(directory) !== relative) continue
    if (!showHidden && basename(directory).startsWith(".")) continue
    entries.push(demoEntry(directory, { isDir: true }))
  }
  for (const file of manifest.files) {
    if (dirname(file.path) !== relative) continue
    if (!showHidden && basename(file.path).startsWith(".")) continue
    entries.push(demoEntry(file.path, { isDir: false, size: file.size, modified: file.modified }))
  }
  return entries.sort(
    (left, right) =>
      Number(right.is_dir) - Number(left.is_dir) ||
      left.name.toLowerCase().localeCompare(right.name.toLowerCase()),
  )
}

async function readDemoText(path) {
  const relative = relativeTo(DEMO_ROOT, normalizePath(path))
  const response = await fetch(demoUrl(relative))
  if (!response.ok) throw new Error(`Cannot read ${basename(path)}.`)
  return response.text()
}

async function readDemoBinary(path) {
  const relative = relativeTo(DEMO_ROOT, normalizePath(path))
  const response = await fetch(demoUrl(relative))
  if (!response.ok) throw new Error(`Cannot read ${basename(path)}.`)
  return response.arrayBuffer()
}

async function searchDemo(query, showHidden) {
  const manifest = await loadDemoManifest()
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const results = []
  for (const directory of manifest.directories) {
    if (!directory) continue
    if (!showHidden && basename(directory).startsWith(".")) continue
    if (basename(directory).toLowerCase().includes(needle)) {
      results.push(demoEntry(directory, { isDir: true }))
    }
  }
  for (const file of manifest.files) {
    if (!showHidden && basename(file.path).startsWith(".")) continue
    if (basename(file.path).toLowerCase().includes(needle)) {
      results.push(demoEntry(file.path, { isDir: false, size: file.size, modified: file.modified }))
    }
  }
  return results.sort(
    (left, right) =>
      Number(right.is_dir) - Number(left.is_dir) ||
      left.path.length - right.path.length ||
      left.path.localeCompare(right.path),
  )
}

function topicsKey(root) {
  return `${TOPICS_PREFIX}${root}`
}

export function isDemoRoot(root) {
  return normalizePath(root) === DEMO_ROOT
}

export async function listDirectory(path, showHidden = false) {
  if (!inTauri || isDemoRoot(path)) return listDemoDirectory(path, showHidden)
  return invoke("list_directory", { path, showHidden })
}

export async function readTextFile(path) {
  if (!inTauri || isDemoRoot(path)) return readDemoText(path)
  return invoke("read_text_file", { path })
}

export async function readBinaryFile(path) {
  if (!inTauri || isDemoRoot(path)) return readDemoBinary(path)
  const data = await invoke("read_binary_file", { path })
  if (data instanceof ArrayBuffer) return data
  if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
  if (Array.isArray(data)) return new Uint8Array(data).buffer
  return data
}

export async function searchFiles(root, query, showHidden = false) {
  if (!inTauri || isDemoRoot(root)) return searchDemo(query, showHidden)
  return invoke("search_files", { root, query, showHidden })
}

export async function chooseFolder() {
  if (!inTauri) return null
  const { open } = await import("@tauri-apps/plugin-dialog")
  const selected = await open({
    directory: true,
    multiple: false,
    title: "Open a folder in Sidequest",
  })
  return typeof selected === "string" ? selected : null
}

export async function authorizeWorkspace(root) {
  if (!inTauri || isDemoRoot(root)) return root
  return invoke("authorize_workspace", { path: root })
}

export async function openWorkspace(root) {
  const authorized = await authorizeWorkspace(root)
  const entries = await listDirectory(authorized, false)
  return {
    root: normalizePath(authorized),
    name: basename(authorized) || authorized,
    entries,
    isDemo: false,
  }
}

export async function openDemoWorkspace() {
  const manifest = await loadDemoManifest()
  const entries = await listDirectory(DEMO_ROOT, false)
  return {
    root: DEMO_ROOT,
    name: manifest.name,
    entries,
    isDemo: true,
  }
}

export async function loadConversations(root) {
  if (!inTauri || isDemoRoot(root)) {
    try {
      const raw = localStorage.getItem(topicsKey(root))
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  }
  const raw = await invoke("load_conversations", { workspace: root })
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function saveConversations(root, payload) {
  const contents = JSON.stringify(payload)
  if (!inTauri || isDemoRoot(root)) {
    localStorage.setItem(topicsKey(root), contents)
    return
  }
  await invoke("save_conversations", { workspace: root, contents })
}

export async function openExternal(url) {
  if (!/^(https?:|mailto:)/i.test(url)) {
    throw new Error("Only web and email links can be opened externally.")
  }
  if (inTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener")
    return openUrl(url)
  }
  window.open(url, "_blank", "noopener,noreferrer")
}

export async function revealItem(path) {
  if (!inTauri) return false
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener")
  await revealItemInDir(path)
  return true
}

export function loadRecent() {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item) => item?.root) : []
  } catch {
    return []
  }
}

export function addRecent({ root, name, isDemo }) {
  if (isDemo || isDemoRoot(root)) return loadRecent()
  const recent = loadRecent().filter((item) => item.root !== root)
  recent.unshift({ root, name, openedAt: Date.now() })
  const trimmed = recent.slice(0, 6)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(trimmed))
  } catch {
    /* ignore quota errors */
  }
  return trimmed
}

export function removeRecent(root) {
  const recent = loadRecent().filter((item) => item.root !== root)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent))
  } catch {
    /* ignore */
  }
  return recent
}
