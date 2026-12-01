import {
  addRecent,
  chooseFolder,
  inTauri,
  openDemoWorkspace,
  openExternal,
  openWorkspace,
  revealItem,
} from "./lib/fs.js"
import { copyText, debounce } from "./lib/dom.js"
import { hydrateIcons } from "./lib/icons.js"
import { basename, dirname, fileKind } from "./lib/paths.js"
import { attachImages, handleAsk, initAssistant, refreshFromState } from "./assistant.js"
import { initDialogs, openAskDialog, toast } from "./dialogs.js"
import { initSelection } from "./selection.js"
import { initSettings, openSettings } from "./settings-panel.js"
import { initTree, refresh as refreshTree, revealPath, updateActive } from "./tree.js"
import {
  getActiveSelection,
  getDocumentText,
  initViewer,
  openFile as openViewerFile,
  showWelcomePage,
} from "./viewer/index.js"
import { renderWelcome } from "./welcome.js"
import {
  loadUiState,
  onTopicSaveError,
  saveTopicsNow,
  saveUiState,
  setWorkspace,
  state,
} from "./state.js"

const app = document.querySelector("#app")
const stage = () => document.querySelector("#viewer-stage")

let ui = loadUiState()
let nativeWindowPromise = null

function setWindowTitle(title) {
  document.title = title
  if (!inTauri) return
  nativeWindowPromise ??= import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
    getCurrentWindow(),
  )
  nativeWindowPromise.then((window) => window.setTitle(title)).catch(() => {})
}

function isNarrow() {
  return window.innerWidth <= 1000
}

function applyUiState() {
  if (isNarrow() && ui.sidebarOpen && ui.assistantOpen) ui.sidebarOpen = false
  app.classList.toggle("sidebar-closed", !ui.sidebarOpen)
  app.classList.toggle("assistant-closed", !ui.assistantOpen)
  document.documentElement.style.setProperty("--sidebar-width", `${ui.sidebarWidth}px`)
  document.documentElement.style.setProperty("--assistant-width", `${ui.assistantWidth}px`)
  document.querySelector("#toggle-sidebar").setAttribute("aria-pressed", String(ui.sidebarOpen))
  document.querySelector("#toggle-assistant").setAttribute("aria-pressed", String(ui.assistantOpen))
  document.querySelector("#show-hidden").setAttribute("aria-pressed", String(ui.showHidden))
  state.showHidden = ui.showHidden
  saveUiState(ui)
}

function workspaceLabels() {
  const workspace = state.workspace
  document.querySelector("#workspace-pill").hidden = !workspace
  document.querySelector("#refresh-workspace").hidden = !workspace
  document.querySelector("#project-name").textContent = workspace?.name ?? "No folder open"
  const projectPath = document.querySelector("#project-path")
  projectPath.textContent = workspace
    ? workspace.isDemo
      ? "Bundled demo project"
      : workspace.root
    : "Choose a folder to begin"
  projectPath.title = workspace && !workspace.isDemo ? workspace.root : ""
  document.querySelector("#workspace-name").textContent = workspace?.name ?? ""
}

function showWelcome() {
  setWindowTitle("Sidequest")
  showWelcomePage()
  refreshFromState()
  renderWelcome(stage(), {
    openFolder: () => void openFolder(),
    openDemo: () => void openDemo(),
    openRecent: (root) => void openRecent(root),
  })
  updateActive()
}

async function loadWorkspace(loader, { silent = false } = {}) {
  try {
    if (state.workspace) await saveTopicsNow()
    const workspace = await loader()
    await setWorkspace(workspace)
    if (!workspace.isDemo) state.recent = addRecent(workspace)
    workspaceLabels()
    await refreshTree({ collapse: true })
    refreshFromState()
    showWelcome()
    return workspace
  } catch (error) {
    if (!silent) toast(error?.message || "Could not open that folder.", "error")
    return null
  }
}

async function openFolder() {
  if (!inTauri) {
    toast("Opening local folders is available in the desktop app. Try the demo here.", "info")
    return
  }
  const folder = await chooseFolder()
  if (folder) await loadWorkspace(() => openWorkspace(folder))
}

async function openRecent(root) {
  const workspace = await loadWorkspace(() => openWorkspace(root))
  if (!workspace) {
    state.recent = state.recent.filter((item) => item.root !== root)
    showWelcome()
  }
}

async function openStartupLocation() {
  if (!inTauri) return false
  try {
    const { invoke } = await import("@tauri-apps/api/core")
    const location = await invoke("startup_location")
    if (!location?.folder) return false
    const workspace = await loadWorkspace(() => openWorkspace(location.folder))
    if (!workspace) return false
    if (location.file) {
      await openFile({
        path: location.file,
        name: basename(location.file),
        kind: fileKind(location.file),
        size: 0,
        modified: null,
      })
    } else {
      const rootEntries = state.tree.get(state.workspace.root) ?? []
      const readme =
        rootEntries.find((entry) => /^readme\.md$/i.test(entry.name)) ??
        rootEntries.find((entry) => fileKind(entry.name) === "markdown")
      if (readme) await openFile(readme)
    }
    return true
  } catch (error) {
    console.warn("Could not open the startup location", error)
    return false
  }
}

async function openDemo() {
  const workspace = await loadWorkspace(() => openDemoWorkspace())
  if (!workspace) return
  const rootEntries = state.tree.get(state.workspace.root) ?? []
  const readme =
    rootEntries.find((entry) => /^readme\.md$/i.test(entry.name)) ??
    rootEntries.find((entry) => fileKind(entry.name) === "markdown")
  if (readme) await openFile(readme)
}

async function openFile(entry) {
  await openViewerFile(entry)
  updateActive()
  refreshFromState()
  if (state.workspace) void revealPath(entry.path)
}

function expandAssistant() {
  if (isNarrow()) ui.sidebarOpen = false
  if (!ui.assistantOpen) ui.assistantOpen = true
  applyUiState()
}

function expandSidebar() {
  if (isNarrow()) ui.assistantOpen = false
  if (!ui.sidebarOpen) ui.sidebarOpen = true
  applyUiState()
}

function closeSidebar() {
  if (ui.sidebarOpen) {
    ui.sidebarOpen = false
    applyUiState()
  }
}

async function openLink(url) {
  try {
    await openExternal(url)
  } catch (error) {
    toast(error?.message || "Could not open that link.", "error")
  }
}

async function openExternally(path) {
  if (!inTauri) {
    toast("Opening files is available in the desktop app.", "info")
    return
  }
  const { openPath } = await import("@tauri-apps/plugin-opener")
  try {
    await openPath(path)
  } catch (error) {
    toast(error?.message || "Could not open that file.", "error")
  }
}

async function reveal(path) {
  if (!inTauri) return
  try {
    await revealItem(path)
  } catch (error) {
    toast(error?.message || "Could not reveal that file.", "error")
  }
}

async function copyPath(path) {
  const copied = await copyText(path)
  toast(copied ? "Copied the file path." : "Could not copy the path.", copied ? "success" : "error")
}

function toggleSidebar() {
  ui.sidebarOpen = !ui.sidebarOpen
  if (ui.sidebarOpen && isNarrow()) ui.assistantOpen = false
  applyUiState()
}

function toggleAssistant() {
  ui.assistantOpen = !ui.assistantOpen
  if (ui.assistantOpen && isNarrow()) ui.sidebarOpen = false
  applyUiState()
}

function initResizer(element, side) {
  if (!element) return
  let startX = 0
  let startWidth = 0
  let dragging = false

  element.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return
    event.preventDefault()
    dragging = true
    startX = event.clientX
    startWidth =
      side === "left"
        ? document.querySelector("#sidebar").getBoundingClientRect().width
        : document.querySelector("#assistant").getBoundingClientRect().width
    element.classList.add("dragging")
    element.setPointerCapture?.(event.pointerId)
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
  })

  element.addEventListener("pointermove", (event) => {
    if (!dragging) return
    const delta = event.clientX - startX
    if (side === "left") {
      const width = Math.min(460, Math.max(210, startWidth + delta))
      ui.sidebarWidth = width
      document.documentElement.style.setProperty("--sidebar-width", `${width}px`)
    } else {
      const width = Math.min(620, Math.max(320, startWidth - delta))
      ui.assistantWidth = width
      document.documentElement.style.setProperty("--assistant-width", `${width}px`)
    }
  })

  const stop = () => {
    if (!dragging) return
    dragging = false
    element.classList.remove("dragging")
    document.body.style.cursor = ""
    document.body.style.userSelect = ""
    saveUiState(ui)
  }
  element.addEventListener("pointerup", stop)
  element.addEventListener("pointercancel", stop)
  element.addEventListener("dblclick", () => {
    if (side === "left") ui.sidebarWidth = 276
    else ui.assistantWidth = 404
    applyUiState()
  })
}

function selectionPayload(question = "") {
  if (!state.currentFile) {
    toast("Open a document first.", "info")
    return null
  }
  const fromViewer = getActiveSelection()
  const domSelection = window.getSelection()
  const text =
    fromViewer?.text ??
    (domSelection && !domSelection.isCollapsed ? domSelection.toString().trim() : "")
  if (!text) {
    toast("Select a passage first.", "info")
    return null
  }
  return {
    excerpt: text,
    source: state.currentFile.path,
    docPath: state.currentFile.path,
    docName: state.currentFile.name,
    question,
    anchor: fromViewer?.anchor ?? { quote: text, kind: state.currentFile.kind },
  }
}

function initKeyboard() {
  window.addEventListener("keydown", (event) => {
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    const typing =
      document.activeElement?.tagName === "TEXTAREA" ||
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.isContentEditable

    if (mod && key === "o") {
      event.preventDefault()
      void openFolder()
      return
    }
    if (mod && key === "b") {
      event.preventDefault()
      toggleSidebar()
      return
    }
    if (mod && key === "j") {
      event.preventDefault()
      toggleAssistant()
      return
    }
    if (mod && key === ",") {
      event.preventDefault()
      openSettings()
      return
    }
    if (mod && key === "a" && event.shiftKey) {
      event.preventDefault()
      const payload = selectionPayload()
      if (payload) openAskDialog(payload)
      return
    }
    if (key === "/" && !typing) {
      event.preventDefault()
      expandSidebar()
      document.querySelector("#file-search")?.focus()
    }
  })
}

function initTopbar() {
  document.querySelector("#open-folder").addEventListener("click", () => void openFolder())
  document.querySelector("#sidebar-open").addEventListener("click", () => void openFolder())
  document.querySelector("#sidebar-empty-open").addEventListener("click", () => void openFolder())
  document.querySelector("#brand").addEventListener("click", () => showWelcome())
  document.querySelector("#toggle-sidebar").addEventListener("click", toggleSidebar)
  document.querySelector("#toggle-assistant").addEventListener("click", toggleAssistant)
  document.querySelector("#open-settings").addEventListener("click", openSettings)
  document.querySelector("#refresh-workspace").addEventListener("click", async () => {
    await refreshTree()
    toast("Folder rescanned.")
  })
}

function initDragDrop() {
  if (!inTauri) return
  import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => {
    getCurrentWebview().onDragDropEvent(async (event) => {
      if (event.payload.type !== "drop") return
      const path = event.payload.paths?.[0]
      if (!path) return
      const workspace = await loadWorkspace(() => openWorkspace(path), { silent: true })
      if (workspace) return
      const parent = dirname(path)
      if (!parent) return
      const opened = await loadWorkspace(() => openWorkspace(parent))
      if (opened) {
        await openFile({
          path,
          name: basename(path),
          kind: fileKind(path),
          size: 0,
          modified: null,
        })
      }
    })
  })
}

async function boot() {
  hydrateIcons(document)
  onTopicSaveError((error) => {
    toast(`Could not save the conversation: ${error?.message || error}`, "error")
  })
  applyUiState()
  workspaceLabels()

  initViewer({
    toast,
    openLink,
    openExternally,
    reveal,
    copyPath,
    attachImages,
    onOpened: (file) => {
      setWindowTitle(`${file.name} — Sidequest`)
      updateActive()
      refreshFromState()
      if (state.workspace) void revealPath(file.path)
    },
    onClosed: () => {
      setWindowTitle("Sidequest")
      updateActive()
    },
  })
  initDialogs({ onAsk: (payload) => void handleAsk(payload) })
  initSettings({ onSaved: () => refreshFromState() })
  initTree({ openFile, toast, closeSidebar })
  initAssistant({
    toast,
    openSettings,
    openFolder,
    expandAssistant,
    getDocumentText,
  })
  initSelection({
    openAsk: openAskDialog,
    toast,
    getActiveSelection,
  })
  initTopbar()
  initKeyboard()
  initDragDrop()
  initResizer(document.querySelector("#resizer-left"), "left")
  initResizer(document.querySelector("#resizer-right"), "right")

  window.addEventListener(
    "resize",
    debounce(() => {
      if (isNarrow() && ui.sidebarOpen && ui.assistantOpen) {
        ui.sidebarOpen = false
        applyUiState()
      }
    }, 180),
  )

  showWelcome()

  if (inTauri) {
    await openStartupLocation()
  } else {
    await openDemo()
  }
}

window.addEventListener("beforeunload", () => {
  void saveTopicsNow()
})
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void saveTopicsNow()
})

void boot()
