import { loadConversations, loadRecent, saveConversations } from "./lib/fs.js"
import { inTauri } from "./lib/env.js"
import { sanitizeAnchor } from "./lib/anchors.js"
import {
  limitImageHistory,
  MAX_ATTACHMENTS,
  MAX_SAVED_IMAGE_CHARS_BROWSER,
  MAX_SAVED_IMAGE_CHARS_TAURI,
  sanitizeAttachment,
} from "./lib/images.js"
import { normalizeSettings, defaultSettings } from "./lib/providers.js"
import { loadSettings, saveSettings } from "./lib/settings.js"
import { normalizePath } from "./lib/paths.js"

const UI_KEY = "sidequest:ui:v1"

export const state = {
  workspace: null,
  tree: new Map(),
  expanded: new Set(),
  currentFile: null,
  topics: [],
  activeTopicId: null,
  settings: loadSettings(),
  recent: loadRecent(),
  showHidden: false,
  streaming: false,
}

let saveTimer = null
let saveErrorHandler = () => {}

export function onTopicSaveError(handler) {
  saveErrorHandler = handler
}

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function sanitizeMessage(message) {
  if (!message || typeof message !== "object") return null
  const role = message.role === "assistant" ? "assistant" : "user"
  const content = typeof message.content === "string" ? message.content : ""
  let status = ["streaming", "done", "error", "stopped"].includes(message.status)
    ? message.status
    : "done"
  if (status === "streaming") status = content.trim() ? "stopped" : "error"
  return {
    id: typeof message.id === "string" ? message.id : newId(),
    role,
    content,
    question: typeof message.question === "string" ? message.question : "",
    excerpt: typeof message.excerpt === "string" ? message.excerpt : "",
    source: typeof message.source === "string" ? message.source : "",
    docPath: typeof message.docPath === "string" ? message.docPath : "",
    anchor: sanitizeAnchor(message.anchor),
    docContext: typeof message.docContext === "string" ? message.docContext : "",
    includeDoc: Boolean(message.includeDoc),
    attachments: Array.isArray(message.attachments)
      ? message.attachments.map(sanitizeAttachment).filter(Boolean).slice(0, MAX_ATTACHMENTS)
      : [],
    createdAt: Number(message.createdAt) || Date.now(),
    status,
    error:
      typeof message.error === "string" && message.error
        ? message.error
        : status === "error"
          ? "The app closed before an answer arrived."
          : "",
  }
}

function sanitizeTopic(topic) {
  if (!topic || typeof topic !== "object") return null
  const messages = Array.isArray(topic.messages)
    ? topic.messages.map(sanitizeMessage).filter(Boolean).slice(-250)
    : []
  return {
    id: typeof topic.id === "string" ? topic.id : newId(),
    title: String(topic.title || "Untitled topic").slice(0, 140),
    createdAt: Number(topic.createdAt) || Date.now(),
    updatedAt: Number(topic.updatedAt) || Date.now(),
    docPath: typeof topic.docPath === "string" ? topic.docPath : "",
    docName: typeof topic.docName === "string" ? topic.docName : "",
    messages,
  }
}

export function titleFromQuestion(question, docName) {
  const cleaned = String(question || "")
    .replace(/[#>*_`~[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (cleaned) return cleaned.length > 72 ? `${cleaned.slice(0, 69).trimEnd()}…` : cleaned
  return docName ? `About ${docName}` : "New topic"
}

export function hydrateTopics(payload) {
  const list = Array.isArray(payload) ? payload : payload?.topics
  const topics = Array.isArray(list) ? list.map(sanitizeTopic).filter(Boolean) : []
  state.topics = topics.slice(0, 80)
  const wanted = payload?.activeTopicId
  state.activeTopicId = state.topics.some((topic) => topic.id === wanted)
    ? wanted
    : [...state.topics].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null
}

export async function setWorkspace(workspace) {
  state.workspace = workspace
  state.tree = new Map()
  state.expanded = new Set()
  state.currentFile = null
  state.topics = []
  state.activeTopicId = null
  try {
    const stored = await loadConversations(workspace.root)
    hydrateTopics(stored)
  } catch (error) {
    console.warn("Could not load conversations", error)
  }
  if (!workspace.isDemo) {
    state.recent = loadRecent()
  }
}

export function activeTopic() {
  return state.topics.find((topic) => topic.id === state.activeTopicId) ?? null
}

export function topicById(id) {
  return state.topics.find((topic) => topic.id === id) ?? null
}

export function createTopic({ question, docPath, docName, excerpt, source }) {
  const now = Date.now()
  const topic = {
    id: newId(),
    title: titleFromQuestion(question, docName),
    createdAt: now,
    updatedAt: now,
    docPath: docPath ?? "",
    docName: docName ?? "",
    messages: [],
  }
  state.topics.unshift(topic)
  state.topics = state.topics.slice(0, 80)
  state.activeTopicId = topic.id
  scheduleSaveTopics()
  return topic
}

export function addMessage(topicId, message) {
  const topic = topicById(topicId)
  if (!topic) return null
  const entry = { id: newId(), createdAt: Date.now(), status: "done", ...message }
  topic.messages.push(entry)
  topic.messages = topic.messages.slice(-250)
  topic.updatedAt = Date.now()
  scheduleSaveTopics()
  return entry
}

export function updateMessage(topicId, messageId, patch) {
  const topic = topicById(topicId)
  if (!topic) return null
  const message = topic.messages.find((item) => item.id === messageId)
  if (!message) return null
  Object.assign(message, patch)
  topic.updatedAt = Date.now()
  scheduleSaveTopics()
  return message
}

export function updateTopic(topicId, patch) {
  const topic = topicById(topicId)
  if (!topic) return null
  Object.assign(topic, patch, { updatedAt: Date.now() })
  scheduleSaveTopics()
  return topic
}

export function deleteTopic(topicId) {
  state.topics = state.topics.filter((topic) => topic.id !== topicId)
  if (state.activeTopicId === topicId) {
    state.activeTopicId = [...state.topics].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null
  }
  scheduleSaveTopics()
}

export function setActiveTopic(topicId) {
  state.activeTopicId = topicId && topicById(topicId) ? topicId : null
  scheduleSaveTopics()
}

export function setSettings(next) {
  state.settings = normalizeSettings(next)
  saveSettings(state.settings)
}

export function resetSettings() {
  setSettings(defaultSettings())
}

export function scheduleSaveTopics() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    void saveTopicsNow()
  }, 350)
}

export async function saveTopicsNow() {
  if (!state.workspace) return
  clearTimeout(saveTimer)
  const imageBudget = inTauri ? MAX_SAVED_IMAGE_CHARS_TAURI : MAX_SAVED_IMAGE_CHARS_BROWSER
  const payload = {
    version: 1,
    savedAt: Date.now(),
    activeTopicId: state.activeTopicId,
    // Keep recent screenshots and drop the oldest image data if the
    // conversation would otherwise grow past the storage limit. The live
    // state is untouched, so images stay usable for the rest of the session.
    topics: limitImageHistory(state.topics, imageBudget),
  }
  try {
    await saveConversations(state.workspace.root, payload)
  } catch (error) {
    console.warn("Could not save conversations", error)
    saveErrorHandler(error)
  }
}

export function loadUiState() {
  const fallback = {
    sidebarOpen: window.innerWidth > 900,
    assistantOpen: window.innerWidth > 700,
    sidebarWidth: 276,
    assistantWidth: 404,
    showHidden: false,
  }
  try {
    const raw = localStorage.getItem(UI_KEY)
    if (!raw) return fallback
    const saved = JSON.parse(raw)
    return {
      sidebarOpen: typeof saved.sidebarOpen === "boolean" ? saved.sidebarOpen : fallback.sidebarOpen,
      assistantOpen:
        typeof saved.assistantOpen === "boolean" ? saved.assistantOpen : fallback.assistantOpen,
      sidebarWidth: clampNumber(saved.sidebarWidth, 210, 460, fallback.sidebarWidth),
      assistantWidth: clampNumber(saved.assistantWidth, 320, 620, fallback.assistantWidth),
      showHidden: Boolean(saved.showHidden),
    }
  } catch {
    return fallback
  }
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

export function saveUiState(ui) {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(ui))
  } catch {
    /* ignore */
  }
}

export function workspaceRelative(path) {
  if (!state.workspace) return path
  const root = normalizePath(state.workspace.root).replace(/[\\/]+$/, "")
  const normalized = normalizePath(path)
  if (normalized === root) return state.workspace.name
  return normalized.slice(root.length).replace(/^[\\/]+/, "")
}
