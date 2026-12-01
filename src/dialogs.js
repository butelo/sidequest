import { create, formatBytes } from "./lib/dom.js"
import { icon } from "./lib/icons.js"
import { attachmentSummary } from "./lib/images.js"
import { state, activeTopic } from "./state.js"

let askHandler = null
let askPayload = null

const askDialog = () => document.querySelector("#ask-dialog")
const askForm = () => document.querySelector("#ask-form")
const askQuestion = () => document.querySelector("#ask-question")
const askExcerpt = () => document.querySelector("#ask-excerpt")
const askSourceLabel = () => document.querySelector("#ask-source-label")
const askSourceCount = () => document.querySelector("#ask-source-count")
const askTopicSelect = () => document.querySelector("#ask-topic-select")
const askIncludeDoc = () => document.querySelector("#ask-include-doc")
const continueRadio = () => document.querySelector("#topic-mode-continue")

export function initDialogs({ onAsk }) {
  askHandler = onAsk
  const dialog = askDialog()
  const form = askForm()
  const topicSelect = askTopicSelect()
  const includeDoc = askIncludeDoc()

  for (const radio of form.querySelectorAll('input[name="topic-mode"]')) {
    radio.addEventListener("change", () => {
      topicSelect.disabled = form.querySelector('input[name="topic-mode"]:checked')?.value !== "continue"
    })
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault()
    const question = askQuestion().value.trim()
    if (!question) {
      toast("Write a question first.", "error")
      askQuestion().focus()
      return
    }
    const mode = form.querySelector('input[name="topic-mode"]:checked')?.value === "continue" ? "continue" : "new"
    let topicId = null
    if (mode === "continue") {
      topicId = topicSelect.value
      if (!topicId) {
        toast("Choose a topic to continue.", "error")
        return
      }
    }
    const payload = {
      ...askPayload,
      question,
      mode,
      topicId,
      includeDoc: includeDoc.checked,
    }
    dialog.close()
    askHandler?.(payload)
  })

  askQuestion().addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      form.requestSubmit()
    }
  })

  for (const button of dialog.querySelectorAll("[data-close-dialog]")) {
    button.addEventListener("click", () => dialog.close())
  }
  bindBackdropClose(dialog)
  bindBackdropClose(document.querySelector("#settings-dialog"))

  const imageDialog = document.querySelector("#image-dialog")
  const image = document.querySelector("#image-dialog-img")
  document.querySelector("#image-dialog-close").addEventListener("click", () => imageDialog.close())
  imageDialog.addEventListener("close", () => {
    image.removeAttribute("src")
    image.alt = ""
  })
  bindBackdropClose(imageDialog)
}

export function bindBackdropClose(dialog) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close()
  })
}

export function openImagePreview(attachment) {
  if (!attachment?.dataUrl) return
  const dialog = document.querySelector("#image-dialog")
  const image = document.querySelector("#image-dialog-img")
  const name = document.querySelector("#image-dialog-name")
  if (!dialog || !image || !name) return
  image.src = attachment.dataUrl
  image.alt = attachment.name || "Attached image"
  name.textContent = [attachment.name, attachmentSummary(attachment), formatBytes(attachment.bytes)]
    .filter(Boolean)
    .join(" · ")
  if (!dialog.open) dialog.showModal()
}

export function openAskDialog(payload) {
  askPayload = {
    excerpt: payload.excerpt ?? "",
    source: payload.source ?? "",
    docPath: payload.docPath ?? "",
    docName: payload.docName ?? "",
    question: payload.question ?? "",
    includeDoc: Boolean(payload.includeDoc),
    forceIncludeDoc: Boolean(payload.forceIncludeDoc),
    anchor: payload.anchor ?? null,
  }
  const form = askForm()
  const excerpt = askPayload.excerpt.trim()
  const dialog = askDialog()

  askExcerpt().textContent = excerpt
    ? excerpt
    : "No passage selected. The whole document will be included so the companion has something to read."
  askExcerpt().hidden = false
  askSourceLabel().textContent = excerpt ? "Selected passage" : "Document context"
  askSourceCount().textContent = excerpt
    ? `${excerpt.length.toLocaleString()} characters`
    : askPayload.docName || "Whole document"

  askQuestion().value = askPayload.question
  const includeDoc = askIncludeDoc()
  const row = document.querySelector("#ask-include-doc-row")
  if (askPayload.forceIncludeDoc || !excerpt) {
    includeDoc.checked = true
    includeDoc.disabled = true
    row.title = "A whole-document question always includes the document."
  } else {
    includeDoc.checked = askPayload.includeDoc
    includeDoc.disabled = false
    row.title = ""
  }

  const topicSelect = askTopicSelect()
  topicSelect.replaceChildren()
  const topics = [...state.topics].sort((a, b) => b.updatedAt - a.updatedAt)
  if (!topics.length) {
    topicSelect.append(create("option", { value: "", text: "No topics yet" }))
  }
  for (const topic of topics) {
    topicSelect.append(
      create("option", {
        value: topic.id,
        text: `${topic.title}${topic.docName ? ` — ${topic.docName}` : ""}`,
      }),
    )
  }
  const active = activeTopic()
  if (active && topics.some((topic) => topic.id === active.id)) topicSelect.value = active.id

  const continueInput = continueRadio()
  const canContinue = topics.length > 0
  continueInput.disabled = !canContinue
  const continueLabel = continueInput.closest(".choice")
  continueLabel.classList.toggle("is-disabled", !canContinue)
  if (!canContinue) {
    continueLabel.title = "Ask a first question to create a topic."
  }

  form.querySelector('input[name="topic-mode"][value="new"]').checked = true
  topicSelect.disabled = true

  dialog.showModal()
  requestAnimationFrame(() => {
    askQuestion().focus()
    const value = askQuestion().value
    askQuestion().setSelectionRange(value.length, value.length)
  })
}

export function toast(message, kind = "info") {
  const host = document.querySelector("#toast-host")
  const node = create("div", { class: `toast ${kind}`, role: "status" })
  node.append(create("span", { text: message }))
  host.append(node)
  const timeout = kind === "error" ? 7000 : 3800
  setTimeout(() => {
    node.style.opacity = "0"
    node.style.transform = "translateY(4px)"
    node.style.transition = "opacity 160ms ease, transform 160ms ease"
    setTimeout(() => node.remove(), 200)
  }, timeout)
}

export function confirmDialog({
  title = "Are you sure?",
  message = "",
  confirmLabel = "Delete",
  danger = true,
} = {}) {
  const dialog = document.querySelector("#confirm-dialog")
  document.querySelector("#confirm-title").textContent = title
  document.querySelector("#confirm-message").textContent = message
  const ok = document.querySelector("#confirm-ok")
  ok.textContent = confirmLabel
  ok.className = danger ? "button danger" : "button primary"
  dialog.returnValue = ""
  dialog.showModal()
  return new Promise((resolve) => {
    const onClose = () => {
      dialog.removeEventListener("close", onClose)
      resolve(dialog.returnValue === "confirm")
    }
    dialog.addEventListener("close", onClose)
  })
}
