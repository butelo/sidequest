import { create, copyText, formatBytes, formatTime, rafThrottle } from "./lib/dom.js"
import { openExternal } from "./lib/fs.js"
import { icon } from "./lib/icons.js"
import { attachmentSummary, createImageAttachment, MAX_ATTACHMENTS } from "./lib/images.js"
import { markdownToHtml, renderMarkdown } from "./lib/markdown.js"
import { configFor, providerFor, providerSupportsImages } from "./lib/providers.js"
import { relativeTo } from "./lib/paths.js"
import { isMissingConfiguration, streamChat } from "./lib/ai.js"
import { documentPathForMessage, sanitizeAnchor } from "./lib/anchors.js"
import { confirmDialog, openImagePreview, toast } from "./dialogs.js"
import { notifyPinsChanged } from "./pins.js"
import {
  activeTopic,
  addMessage,
  createTopic,
  deleteTopic as removeTopic,
  saveTopicsNow,
  setActiveTopic,
  state,
  topicById,
  updateMessage,
} from "./state.js"

const MAX_CONTEXT_CHARS = 24_000
const MAX_HISTORY = 24
const MAX_REQUEST_IMAGES = 8
const DEFAULT_IMAGE_QUESTION = "What can you tell me about this image?"
const CURSOR_IMAGE_MESSAGE =
  "The Cursor CLI provider can’t send images. Switch to OpenAI, Anthropic or another vision-capable provider in assistant settings."

let context = null
let abortController = null
let streamingView = null
let accumulated = ""
let paintStream = null
let pendingAttachments = []
let lastWorkspaceRoot = null

const messagesEl = () => document.querySelector("#messages")
const topicSelectEl = () => document.querySelector("#topic-select")
const bannerEl = () => document.querySelector("#topic-banner")
const followupEl = () => document.querySelector("#followup")
const sendEl = () => document.querySelector("#send-followup")
const stopEl = () => document.querySelector("#stop")
const subEl = () => document.querySelector("#assistant-sub")
const composerEl = () => document.querySelector("#composer")
const attachmentTrayEl = () => document.querySelector("#composer-attachments")
const attachButtonEl = () => document.querySelector("#attach-image")
const imageInputEl = () => document.querySelector("#image-input")

export function initAssistant(ctx) {
  context = ctx
  const select = topicSelectEl()
  const followup = followupEl()

  select.addEventListener("change", () => {
    setActiveTopic(select.value || null)
    render()
  })

  document.querySelector("#new-topic").addEventListener("click", () => {
    setActiveTopic(null)
    render()
    toast("Ready for a new topic. Ask below or select a passage.")
  })

  document.querySelector("#delete-topic").addEventListener("click", async () => {
    const topic = activeTopic()
    if (!topic) return
    const confirmed = await confirmDialog({
      title: "Delete this topic?",
      message: `“${topic.title}” and its ${topic.messages.length} message${
        topic.messages.length === 1 ? "" : "s"
      } will be removed. Your documents are not affected.`,
      confirmLabel: "Delete topic",
    })
    if (!confirmed) return
    removeTopic(topic.id)
    render()
    notifyPinsChanged()
    toast("Topic deleted.")
  })

  sendEl().addEventListener("click", () => void sendFollowup())
  stopEl().addEventListener("click", () => {
    abortController?.abort()
  })

  followup.addEventListener("input", () => {
    autoresize()
    updateComposer()
  })
  followup.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      void sendFollowup()
    }
  })
  followup.addEventListener("paste", onComposerPaste)

  const composer = composerEl()
  composer.addEventListener("dragover", (event) => {
    if (!hasImageTransfer(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
    composer.classList.add("is-dropping")
  })
  composer.addEventListener("dragleave", (event) => {
    if (!composer.contains(event.relatedTarget)) composer.classList.remove("is-dropping")
  })
  composer.addEventListener("drop", (event) => {
    if (!hasImageTransfer(event.dataTransfer)) return
    event.preventDefault()
    composer.classList.remove("is-dropping")
    void addImageFiles([...(event.dataTransfer?.files ?? [])])
  })

  attachButtonEl()?.addEventListener("click", () => {
    if (!providerSupportsImages(state.settings)) {
      toast(CURSOR_IMAGE_MESSAGE, "info")
      return
    }
    imageInputEl()?.click()
  })
  imageInputEl()?.addEventListener("change", () => {
    const input = imageInputEl()
    const files = [...(input.files ?? [])]
    input.value = ""
    if (files.length) void addImageFiles(files)
  })

  attachmentTrayEl()?.addEventListener("click", (event) => {
    const remove = event.target.closest?.("[data-remove-attachment]")
    if (remove) {
      removePendingAttachment(remove.dataset.removeAttachment)
      return
    }
    const preview = event.target.closest?.("[data-preview-attachment]")
    if (preview) {
      const attachment = pendingAttachments.find((item) => item.id === preview.dataset.previewAttachment)
      if (attachment) openImagePreview(attachment)
    }
  })

  messagesEl().addEventListener("click", onMessagesClick)
  document.addEventListener("sidequest:open-conversation", (event) => {
    openConversation(event.detail ?? {})
  })
  render()
}

function imageFileFromItem(item) {
  if (item.kind !== "file") return null
  const file = item.getAsFile?.()
  if (!file) return null
  if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name ?? "")) return file
  return null
}

function onComposerPaste(event) {
  const files = []
  for (const item of event.clipboardData?.items ?? []) {
    const file = imageFileFromItem(item)
    if (file) files.push(file)
  }
  if (!files.length) {
    for (const file of event.clipboardData?.files ?? []) {
      if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|tiff?|bmp)$/i.test(file.name ?? "")) {
        files.push(file)
      }
    }
  }
  if (!files.length) return
  event.preventDefault()
  void addImageFiles(files)
}

function hasImageTransfer(dataTransfer) {
  if (!dataTransfer) return false
  for (const item of dataTransfer.items ?? []) {
    if (item.kind === "file" && item.type.startsWith("image/")) return true
  }
  for (const file of dataTransfer.files ?? []) {
    if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name ?? "")) return true
  }
  return false
}

function attachmentName(file, ordinal) {
  const name = file.name?.trim() ?? ""
  if (name && !/^(image|blob)\.[a-z0-9]+$/i.test(name)) return name
  return ordinal === 1 ? "Screenshot" : `Screenshot ${ordinal}`
}

async function addImageFiles(files) {
  if (state.streaming) {
    toast("Wait for the current answer to finish before attaching an image.", "info")
    return
  }
  if (!providerSupportsImages(state.settings)) {
    toast(CURSOR_IMAGE_MESSAGE, "info")
    return
  }
  const room = MAX_ATTACHMENTS - pendingAttachments.length
  if (room <= 0) {
    toast(`You can attach up to ${MAX_ATTACHMENTS} images to one message.`, "info")
    return
  }
  const candidates = files.filter(Boolean).slice(0, room)
  if (files.length > room) {
    toast(`Only ${room} more image${room === 1 ? "" : "s"} can be added to this message.`, "info")
  }
  const baseIndex = pendingAttachments.length
  let added = 0
  for (const [index, file] of candidates.entries()) {
    try {
      const attachment = await createImageAttachment(
        file,
        attachmentName(file, baseIndex + index + 1),
      )
      pendingAttachments.push(attachment)
      added += 1
    } catch (error) {
      toast(error?.message || "That image could not be attached.", "error")
    }
  }
  if (!added) return
  renderAttachments()
  updateComposer()
  context?.expandAssistant?.()
  focusComposer()
  toast(
    `${added} image${added === 1 ? "" : "s"} ready. Ask a question about it.`,
    "success",
  )
}

function removePendingAttachment(id) {
  pendingAttachments = pendingAttachments.filter((attachment) => attachment.id !== id)
  renderAttachments()
  updateComposer()
  focusComposer()
}

/** Called by the viewers after a whole-image or region snapshot. */
export function attachImages(attachments) {
  const list = (Array.isArray(attachments) ? attachments : []).filter(Boolean)
  if (!list.length) return
  if (state.streaming) {
    toast("Wait for the current answer to finish before attaching an image.", "info")
    return
  }
  if (!providerSupportsImages(state.settings)) {
    toast(CURSOR_IMAGE_MESSAGE, "info")
    return
  }
  const room = MAX_ATTACHMENTS - pendingAttachments.length
  if (room <= 0) {
    toast(`You can attach up to ${MAX_ATTACHMENTS} images to one message.`, "info")
    return
  }
  pendingAttachments.push(...list.slice(0, room))
  if (list.length > room) {
    toast(`Only ${room} more image${room === 1 ? "" : "s"} can be added to this message.`, "info")
  }
  renderAttachments()
  updateComposer()
  context?.expandAssistant?.()
  focusComposer()
  toast("Image attached. Ask a question about it.", "success")
}

function renderAttachments() {
  const host = attachmentTrayEl()
  if (!host) return
  host.replaceChildren()
  host.hidden = pendingAttachments.length === 0
  for (const attachment of pendingAttachments) {
    const details = [attachment.name, attachmentSummary(attachment), formatBytes(attachment.bytes)]
      .filter(Boolean)
      .join(" · ")
    const thumb = create("button", {
      class: "attachment-thumb",
      type: "button",
      title: `${details} — click to preview`,
      "aria-label": `Preview ${attachment.name}`,
      dataset: { previewAttachment: attachment.id },
    })
    thumb.append(create("img", { src: attachment.dataUrl, alt: attachment.name, draggable: false }))
    const remove = create(
      "button",
      {
        class: "attachment-remove",
        type: "button",
        title: `Remove ${attachment.name}`,
        "aria-label": `Remove ${attachment.name}`,
        dataset: { removeAttachment: attachment.id },
      },
      icon("x"),
    )
    host.append(create("div", { class: "attachment-chip" }, thumb, remove))
  }
}

function autoresize() {
  const input = followupEl()
  input.style.height = "auto"
  input.style.height = `${Math.min(160, Math.max(46, input.scrollHeight))}px`
}

function sortedTopics() {
  return [...state.topics].sort((left, right) => right.updatedAt - left.updatedAt)
}

function renderTopicSelect() {
  const select = topicSelectEl()
  const topics = sortedTopics()
  select.replaceChildren()
  if (!topics.length) {
    select.append(create("option", { value: "", text: "No topics yet" }))
    select.disabled = true
    return
  }
  if (!state.activeTopicId) {
    select.append(create("option", { value: "", text: "Select a conversation…" }))
  }
  for (const topic of topics) {
    const label = `${topic.title}${topic.docName ? ` — ${topic.docName}` : ""}`
    select.append(create("option", { value: topic.id, text: label }))
  }
  select.value = state.activeTopicId ?? ""
  select.disabled = state.streaming
}

function renderBanner() {
  const host = bannerEl()
  const topic = activeTopic()
  if (!topic) {
    host.hidden = true
    return
  }
  const firstExcerpt = topic.messages.find((message) => message.excerpt)?.excerpt ?? ""
  host.replaceChildren()
  host.hidden = false
  host.title = topic.docPath || ""
  host.append(
    create("strong", { text: topic.docName || "Conversation" }),
    create("span", {
      class: "topic-banner-quote",
      text: firstExcerpt || "Follow-up questions keep this topic’s context.",
    }),
  )
}

function renderMessages({ keepScroll = false, focusMessageId = null } = {}) {
  const host = messagesEl()
  const topic = activeTopic()
  const nearBottom = isNearBottom()
  host.replaceChildren()
  streamingView = null
  if (!topic) {
    host.append(emptyState())
    return
  }
  const firstUserId = topic.messages.find((message) => message.role === "user")?.id ?? null
  const workspaceRoot = state.workspace?.root ?? ""
  for (const message of topic.messages) {
    let jumpable = false
    if (message.role === "user" && (message.excerpt || message.anchor?.quote)) {
      jumpable = Boolean(
        documentPathForMessage(message, topic, {
          firstUser: message.id === firstUserId,
          workspaceRoot,
        }),
      )
    }
    const node =
      message.role === "assistant"
        ? assistantMessage(message)
        : userMessage(message, { topicId: topic.id, jumpable })
    host.append(node)
    if (message.status === "streaming") {
      streamingView = {
        node,
        body: node.querySelector(".msg-body"),
      }
    }
  }
  if (!topic.messages.length) {
    host.append(
      create(
        "div",
        { class: "assistant-empty small" },
        create("p", { text: "This topic is empty. Ask something from a passage." }),
      ),
    )
  }
  if (focusMessageId) requestAnimationFrame(() => focusMessage(focusMessageId))
  else if (!keepScroll || nearBottom) requestAnimationFrame(scrollToBottom)
}

let focusTimer = 0

function focusMessage(messageId) {
  const node = messagesEl().querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
  if (!node) {
    scrollToBottom()
    return
  }
  node.scrollIntoView({ block: "center", behavior: "smooth" })
  node.classList.remove("is-pin-target")
  void node.offsetWidth
  node.classList.add("is-pin-target")
  clearTimeout(focusTimer)
  focusTimer = window.setTimeout(() => node.classList.remove("is-pin-target"), 2000)
}

function emptyState() {
  const host = create("div", { class: "assistant-empty" })
  host.append(
    create("div", { class: "empty-orb" }, icon("sparkles")),
    create("h3", { text: "Ask about what you’re reading" }),
  )

  if (!state.workspace) {
    host.append(
      create("p", {
        text: "Open a folder to browse your notes and keep conversations — or paste a screenshot below to ask about it right away.",
      }),
      create(
        "button",
        { class: "button", type: "button", onclick: () => context.openFolder?.() },
        icon("folder-open"),
        "Open a folder",
      ),
    )
    return host
  }

  if (!state.currentFile) {
    host.append(
      create("p", {
        text: "Choose a document in the file browser, or paste a screenshot below to ask about it.",
      }),
    )
    return host
  }

  host.append(
    create("p", {
      text: "Select text in the page and choose how you want to ask. You can also paste or attach a screenshot.",
    }),
  )

  const hints = create("div", { class: "empty-hints" })
  hints.append(
    create(
      "div",
      { class: "empty-hint" },
      icon("type"),
      create("span", { text: "Select a passage, then use Ask, Explain or In context." }),
    ),
    create(
      "div",
      { class: "empty-hint" },
      icon("paperclip"),
      create("span", { text: "Paste a screenshot, attach an image, or use Snapshot on an image or PDF." }),
    ),
    create(
      "div",
      { class: "empty-hint" },
      icon("corner-down-left"),
      create("span", { text: "Right-click for the full context menu and quick actions." }),
    ),
    create(
      "div",
      { class: "empty-hint" },
      icon("message"),
      create("span", { text: "Choose a new topic or continue an existing thread in the dialog." }),
    ),
  )
  host.append(hints)

  const missing = isMissingConfiguration(state.settings)
  if (missing) {
    host.append(
      create(
        "button",
        { class: "button", type: "button", onclick: () => context.openSettings() },
        icon("settings"),
        "Set up the companion",
      ),
    )
  }
  return host
}

function messageAttachmentGrid(attachments) {
  const host = create("div", { class: "msg-attachments" })
  for (const attachment of attachments) {
    if (!attachment.dataUrl) {
      host.append(
        create(
          "div",
          {
            class: "msg-attachment is-omitted",
            title: "This image was dropped from storage to keep the conversation small.",
          },
          icon("image"),
          create("span", { text: attachment.name }),
        ),
      )
      continue
    }
    const button = create("button", {
      class: "msg-attachment",
      type: "button",
      title: `${attachment.name} — click to enlarge`,
      "aria-label": `Enlarge ${attachment.name}`,
      onclick: () => openImagePreview(attachment),
    })
    button.append(create("img", { src: attachment.dataUrl, alt: attachment.name, loading: "lazy" }))
    host.append(button)
  }
  return host
}

function userMessage(message, { topicId, jumpable = false } = {}) {
  const node = create("div", { class: "msg msg-user", dataset: { messageId: message.id } })
  const meta = create(
    "div",
    { class: "msg-meta" },
    icon("arrow-up"),
    create("span", { text: "You" }),
    create("span", { class: "msg-time", text: formatTime(message.createdAt) }),
  )
  const body = create("div", { class: "msg-body" })
  if (message.attachments?.length) {
    body.append(messageAttachmentGrid(message.attachments))
  }
  if (message.question) {
    const question = create("p", { class: "msg-question", text: message.question })
    if (jumpable) makeJumpLink(question, topicId, message.id)
    body.append(question)
  }
  if (message.excerpt) {
    const quote = create("blockquote", {
      class: "msg-quote is-collapsed",
      text: message.excerpt,
      title: message.excerpt,
    })
    if (jumpable) makeJumpLink(quote, topicId, message.id)
    body.append(quote)
  }
  const sourceLabel = message.source || ""
  if (sourceLabel || message.includeDoc) {
    const bits = [sourceLabel, message.includeDoc ? "whole document included" : ""]
      .filter(Boolean)
      .join(" · ")
    body.append(create("div", { class: "msg-doc-context" }, icon("file-text"), bits))
  }
  node.append(meta, body)
  const tools = [
    {
      icon: "copy",
      label: "Copy",
      action: () => copyMessage(message),
    },
  ]
  if (jumpable) {
    tools.unshift({
      icon: "locate",
      label: "In document",
      action: () => showInDocument(topicId, message.id),
    })
  }
  node.append(messageTools(tools))
  return node
}

function makeJumpLink(element, topicId, messageId) {
  element.classList.add("is-jump-link")
  element.title = "Show this passage in the document"
  element.setAttribute("role", "button")
  element.tabIndex = 0

  let clickTimer = 0
  const jump = () => showInDocument(topicId, messageId)
  element.addEventListener("click", (event) => {
    const selection = window.getSelection()
    if (
      selection &&
      !selection.isCollapsed &&
      selection.anchorNode &&
      element.contains(selection.anchorNode)
    ) {
      return
    }
    clearTimeout(clickTimer)
    if (event.detail > 1) return
    clickTimer = window.setTimeout(jump, 160)
  })
  element.addEventListener("dblclick", () => clearTimeout(clickTimer))
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    clearTimeout(clickTimer)
    jump()
  })
}

function showInDocument(topicId, messageId) {
  document.dispatchEvent(
    new CustomEvent("sidequest:show-pin", {
      detail: { topicId, messageId },
    }),
  )
}

function assistantMessage(message) {
  const node = create("div", {
    class: "msg msg-assistant",
    dataset: { messageId: message.id },
  })
  const statusLabel =
    message.status === "stopped" ? " · stopped" : message.status === "streaming" ? " · writing" : ""
  node.append(
    create(
      "div",
      { class: "msg-meta" },
      icon("sparkles"),
      create("span", { text: "Companion" }),
      create("span", { class: "msg-time", text: `${formatTime(message.createdAt)}${statusLabel}` }),
    ),
  )

  const body = create("div", {
    class: `msg-body${message.status === "streaming" ? " streaming" : ""}`,
  })
  if (message.status === "error") {
    const error = create("div", { class: "msg-error" })
    error.append(
      create("strong", { text: "The companion couldn’t answer." }),
      create("span", { text: message.error || "The request failed." }),
    )
    error.append(
      create(
        "button",
        {
          class: "button ghost small",
          type: "button",
          dataset: { retryMessage: message.id },
        },
        icon("refresh"),
        "Try again",
      ),
    )
    body.append(error)
  } else if (message.content) {
    renderMarkdown(body, message.content)
  } else if (message.status === "streaming") {
    body.append(create("p", { class: "assistant-thinking", text: "Reading the passage…" }))
  } else {
    body.append(create("p", { class: "muted", text: "No response was recorded." }))
  }

  node.append(body)
  const tools = []
  if (message.content) {
    tools.push({ icon: "copy", label: "Copy", action: () => copyMessage(message) })
  }
  if (message.status === "error" || message.status === "stopped") {
    tools.push({
      icon: "refresh",
      label: "Retry",
      action: () => void retryMessage(message.id),
    })
  }
  if (tools.length) node.append(messageTools(tools))
  return node
}

function messageTools(tools) {
  const host = create("div", { class: "msg-tools" })
  for (const tool of tools) {
    host.append(
      create(
        "button",
        { class: "msg-tool", type: "button", onclick: tool.action, title: tool.label },
        icon(tool.icon),
        tool.label,
      ),
    )
  }
  return host
}

function copyMessage(message) {
  const attachments = (message.attachments ?? [])
    .map((attachment) => attachment.name)
    .filter(Boolean)
  const text =
    message.role === "assistant"
      ? message.content
      : [message.question, message.excerpt, attachments.length ? `Attached images: ${attachments.join(", ")}` : ""]
          .filter(Boolean)
          .join("\n\n")
  void copyText(text).then((copied) => {
    toast(copied ? "Copied to the clipboard." : "Could not copy.", copied ? "success" : "error")
  })
}

function updateComposer() {
  const topic = activeTopic()
  const input = followupEl()
  const hasText = input.value.trim().length > 0
  const hasAttachments = pendingAttachments.length > 0
  const supportsImages = providerSupportsImages(state.settings)
  input.disabled = state.streaming
  input.placeholder = topic
    ? "Ask a follow-up, or paste another screenshot…"
    : "Ask about what you’re reading, or paste a screenshot…"
  sendEl().disabled = state.streaming || (!hasText && !hasAttachments)
  stopEl().hidden = !state.streaming
  const attach = attachButtonEl()
  if (attach) {
    attach.disabled = state.streaming || !supportsImages
    attach.title = supportsImages
      ? "Attach an image — or paste a screenshot into the message box"
      : "The Cursor CLI provider can’t receive images"
  }
  const select = topicSelectEl()
  select.disabled = state.streaming || state.topics.length === 0
  document.querySelector("#new-topic").disabled = state.streaming
  document.querySelector("#delete-topic").disabled = state.streaming || !topic
}

function updateSub() {
  const topic = activeTopic()
  if (topic) {
    subEl().textContent = topic.docName || "Conversation topic"
    return
  }
  const missing = isMissingConfiguration(state.settings)
  if (missing) {
    subEl().textContent = "Set up the companion in settings"
    return
  }
  const provider = providerFor(state.settings)
  const config = configFor(state.settings)
  subEl().textContent = config.model
    ? `${provider.label} · ${config.model}`
    : "Ask about anything you select — or paste a screenshot"
}

export function render({ focusMessageId = null } = {}) {
  renderTopicSelect()
  renderBanner()
  renderMessages({ focusMessageId })
  renderAttachments()
  updateComposer()
  updateSub()
  autoresize()
}

export function openConversation({ topicId, messageId } = {}) {
  const topic = topicById(topicId)
  if (!topic) {
    toast("That conversation is no longer available.", "info")
    return
  }
  if (state.streaming && state.activeTopicId !== topic.id) {
    toast("Wait for the current answer to finish before opening another topic.", "info")
    return
  }
  setActiveTopic(topic.id)
  context?.expandAssistant?.()
  render({ focusMessageId: messageId })
}

function scrollToBottom() {
  const host = messagesEl()
  host.scrollTop = host.scrollHeight
}

function isNearBottom() {
  const host = messagesEl()
  return host.scrollHeight - host.scrollTop - host.clientHeight < 90
}

export async function handleAsk(payload) {
  const question = payload.question?.trim()
  if (!question) return

  let topic =
    payload.mode === "continue" && payload.topicId ? topicById(payload.topicId) : null
  if (!topic) {
    topic = createTopic({
      question,
      docPath: payload.docPath,
      docName: payload.docName,
      excerpt: payload.excerpt,
      source: payload.source,
    })
  }
  setActiveTopic(topic.id)

  let source = payload.source || ""
  if (source && state.workspace) source = relativeTo(state.workspace.root, source)

  const userMessage = addMessage(topic.id, {
    role: "user",
    question,
    excerpt: payload.excerpt || "",
    source,
    docPath: payload.docPath || "",
    anchor:
      sanitizeAnchor(payload.anchor) ??
      (payload.excerpt
        ? sanitizeAnchor({ quote: payload.excerpt, kind: state.currentFile?.kind ?? "" })
        : null),
    includeDoc: Boolean(payload.includeDoc),
    docContext: "",
  })
  notifyPinsChanged()

  render()
  context.expandAssistant?.()
  requestAnimationFrame(scrollToBottom)

  const missing = isMissingConfiguration(state.settings)
  if (missing) {
    addMessage(topic.id, {
      role: "assistant",
      status: "error",
      error: missing,
      content: "",
    })
    render()
    toast(missing, "error")
    context.openSettings()
    return
  }

  if (payload.includeDoc) {
    try {
      const text = await context.getDocumentText?.()
      if (typeof text === "string" && text.trim()) {
        updateMessage(topic.id, userMessage.id, {
          docContext: text.slice(0, MAX_CONTEXT_CHARS),
        })
        if (text.length > MAX_CONTEXT_CHARS) {
          toast("The document was truncated for context.")
        }
      }
    } catch (error) {
      toast(`Could not read the document for context: ${error?.message || error}`, "error")
    }
  }

  await runTurn(topic)
}

async function sendFollowup() {
  const input = followupEl()
  const typed = input.value.trim()
  const attachments = pendingAttachments.slice()
  if ((!typed && !attachments.length) || state.streaming) return
  let topic = activeTopic()
  const question = typed || DEFAULT_IMAGE_QUESTION
  if (!topic) {
    // A composer-started topic has no document anchor: the reader may be
    // asking about a pasted screenshot while an unrelated file is open.
    topic = createTopic({ question, docPath: "", docName: "", excerpt: "", source: "" })
  }
  setActiveTopic(topic.id)
  input.value = ""
  pendingAttachments = []
  renderAttachments()
  autoresize()
  const source = topic.docPath && state.workspace ? relativeTo(state.workspace.root, topic.docPath) : ""
  addMessage(topic.id, {
    role: "user",
    question,
    excerpt: "",
    source,
    includeDoc: false,
    docContext: "",
    attachments,
  })
  render()
  requestAnimationFrame(scrollToBottom)
  await runTurn(topic)
}

function buildApiMessages(topic) {
  const history = topic.messages
    .filter(
      (message) =>
        message.status !== "error" &&
        message.status !== "streaming" &&
        (message.role === "user" || message.content.trim()),
    )
    .slice(-MAX_HISTORY)

  // Follow-ups need the earlier screenshots too. Keep the most recent images
  // across the request so a long conversation cannot balloon the payload.
  let imageBudget = MAX_REQUEST_IMAGES
  const imagesByMessage = new Map()
  for (let index = history.length - 1; index >= 0 && imageBudget > 0; index -= 1) {
    const message = history[index]
    if (message.role !== "user" || !message.attachments?.length) continue
    const available = message.attachments
      .filter((attachment) => attachment.dataUrl)
      .slice(0, imageBudget)
    if (!available.length) continue
    imagesByMessage.set(message.id, available)
    imageBudget -= available.length
  }

  const messages = history.map((message) => {
    const included = imagesByMessage.get(message.id) ?? []
    return {
      role: message.role,
      content:
        message.role === "assistant"
          ? truncate(message.content, 30_000)
          : userContent(message, topic, included),
      images: included.map(({ mimeType, dataUrl }) => ({ mimeType, dataUrl })),
    }
  })
  while (messages.length && messages[0].role === "assistant") messages.shift()
  return messages
}

function userContent(message, topic, includedImages = []) {
  const parts = []
  const source = message.source || topic.docName
  if (source) parts.push(`Source: ${source}`)
  if (message.excerpt) {
    parts.push(`Selected passage:\n"""\n${truncate(message.excerpt, 14_000)}\n"""`)
  }
  if (message.docContext) {
    parts.push(`Document context (truncated):\n"""\n${truncate(message.docContext, MAX_CONTEXT_CHARS)}\n"""`)
  }
  if (includedImages.length) {
    const labels = includedImages
      .map((attachment) =>
        attachment.width && attachment.height
          ? `${attachment.name} (${attachment.width}×${attachment.height})`
          : attachment.name,
      )
      .join(", ")
    parts.push(`Attached image${includedImages.length === 1 ? "" : "s"}: ${labels}`)
  }
  parts.push(`Question: ${message.question || message.content}`)
  return parts.join("\n\n")
}

function truncate(text, limit) {
  if (!text || text.length <= limit) return text ?? ""
  return `${text.slice(0, limit)}\n\n[Truncated to ${limit.toLocaleString()} characters.]`
}

async function runTurn(topic) {
  if (state.streaming) return
  const apiMessages = buildApiMessages(topic)
  if (!apiMessages.length) return

  if (apiMessages.some((message) => message.images?.length) && !providerSupportsImages(state.settings)) {
    addMessage(topic.id, {
      role: "assistant",
      content: "",
      status: "error",
      error: CURSOR_IMAGE_MESSAGE,
    })
    render()
    toast(CURSOR_IMAGE_MESSAGE, "error")
    return
  }

  const placeholder = addMessage(topic.id, {
    role: "assistant",
    content: "",
    status: "streaming",
  })
  renderMessages()
  requestAnimationFrame(scrollToBottom)

  state.streaming = true
  accumulated = ""
  updateComposer()
  abortController = new AbortController()
  streamingView = {
    node: messagesEl().querySelector(`[data-message-id="${placeholder.id}"]`),
    body: null,
  }
  if (streamingView.node) streamingView.body = streamingView.node.querySelector(".msg-body")

  paintStream = rafThrottle(() => {
    if (!streamingView?.body) return
    const nearBottom = isNearBottom()
    streamingView.body.classList.add("streaming")
    streamingView.body.innerHTML = markdownToHtml(accumulated).html
    const placeholderNode = streamingView.body.querySelector(".assistant-thinking")
    placeholderNode?.remove()
    if (nearBottom) scrollToBottom()
  })

  try {
    const answer = await streamChat({
      settings: state.settings,
      messages: apiMessages,
      signal: abortController.signal,
      onDelta: (delta) => {
        accumulated += delta
        const message = topicById(topic.id)?.messages.find((item) => item.id === placeholder.id)
        if (message) message.content = accumulated
        paintStream()
      },
    })
    paintStream()
    updateMessage(topic.id, placeholder.id, {
      content: answer,
      status: "done",
      error: "",
    })
    renderMessages()
    scrollToBottom()
  } catch (error) {
    const message = topicById(topic.id)?.messages.find((item) => item.id === placeholder.id)
    if (error?.name === "AbortError" || abortController.signal.aborted) {
      if (accumulated.trim()) {
        updateMessage(topic.id, placeholder.id, {
          content: accumulated,
          status: "stopped",
        })
      } else if (message) {
        topic.messages = topic.messages.filter((item) => item.id !== placeholder.id)
        if (topic.messages.length) topic.updatedAt = Date.now()
      }
    } else {
      updateMessage(topic.id, placeholder.id, {
        content: accumulated,
        status: "error",
        error: error?.message || "The request failed.",
      })
      toast(error?.message || "The request failed.", "error")
    }
    renderMessages()
    scrollToBottom()
  } finally {
    state.streaming = false
    abortController = null
    streamingView = null
    paintStream = null
    updateComposer()
    updateSub()
    void saveTopicsNow()
  }
}

async function retryMessage(messageId) {
  const topic = activeTopic()
  if (!topic) return
  const index = topic.messages.findIndex((message) => message.id === messageId)
  if (index === -1) return
  topic.messages = topic.messages.slice(0, index)
  topic.updatedAt = Date.now()
  renderMessages()
  if (!buildApiMessages(topic).length) return
  await runTurn(topic)
}

function onMessagesClick(event) {
  const copy = event.target.closest("[data-copy-message]")
  if (copy) {
    const message = activeTopic()?.messages.find((item) => item.id === copy.dataset.copyMessage)
    if (message) copyMessage(message)
    return
  }
  const retry = event.target.closest("[data-retry-message]")
  if (retry) {
    void retryMessage(retry.dataset.retryMessage)
    return
  }
  const link = event.target.closest("a[href]")
  if (link) {
    const href = link.getAttribute("href") ?? ""
    if (/^(https?:|mailto:)/i.test(href)) {
      event.preventDefault()
      void openExternal(href).catch((error) => toast(error.message, "error"))
    }
  }
}

export function focusComposer() {
  followupEl().focus()
}

export function refreshFromState() {
  const root = state.workspace?.root ?? null
  if (root !== lastWorkspaceRoot) {
    lastWorkspaceRoot = root
    pendingAttachments = []
  }
  if (state.streaming) {
    updateSub()
    renderAttachments()
    return
  }
  render()
}
