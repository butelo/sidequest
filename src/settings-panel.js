import { create } from "./lib/dom.js"
import { testConnection } from "./lib/ai.js"
import { clearCursorStatusCache, fetchCursorAgentStatus } from "./lib/cursor-cli.js"
import { inTauri } from "./lib/env.js"
import {
  defaultSettings,
  isCursorProvider,
  normalizeSettings,
  providerFor,
  PROVIDER_ORDER,
  PROVIDERS,
  resolveEndpoint,
} from "./lib/providers.js"
import { setSettings, state } from "./state.js"
import { toast } from "./dialogs.js"

let context = null
let draft = null

let statusRequest = 0
let cliStatusTimer = null

const dialog = () => document.querySelector("#settings-dialog")
const providerSelect = () => document.querySelector("#settings-provider")
const baseRow = () => document.querySelector("#settings-base-row")
const baseInput = () => document.querySelector("#settings-base")
const baseHint = () => document.querySelector("#settings-base-hint")
const modelRow = () => document.querySelector("#settings-model-row")
const modelInput = () => document.querySelector("#settings-model")
const modelOptions = () => document.querySelector("#settings-model-options")
const keyRow = () => document.querySelector("#settings-key-row")
const keyInput = () => document.querySelector("#settings-key")
const keyNote = () => document.querySelector("#settings-key-note")
const cliRow = () => document.querySelector("#settings-cli-row")
const cliInput = () => document.querySelector("#settings-cli")
const cliHint = () => document.querySelector("#settings-cli-hint")
const temperatureRow = () => document.querySelector("#settings-temperature-row")
const temperatureInput = () => document.querySelector("#settings-temperature")
const maxTokensRow = () => document.querySelector("#settings-max-tokens-row")
const maxTokensInput = () => document.querySelector("#settings-max-tokens")
const systemInput = () => document.querySelector("#settings-system")
const testButton = () => document.querySelector("#test-provider")
const testStatus = () => document.querySelector("#test-status")

export function initSettings(ctx) {
  context = ctx
  const select = providerSelect()
  select.replaceChildren()
  for (const id of PROVIDER_ORDER) {
    select.append(create("option", { value: id, text: PROVIDERS[id].label }))
  }
  select.addEventListener("change", () => {
    captureFields()
    draft.provider = select.value
    fill()
  })

  document.querySelector("#toggle-key").addEventListener("click", () => {
    keyInput().type = keyInput().type === "password" ? "text" : "password"
  })

  baseInput().addEventListener("input", () => updateEndpointHint())

  cliInput().addEventListener("input", () => {
    captureFields()
    clearCursorStatusCache()
    statusRequest += 1
    clearTimeout(cliStatusTimer)
    cliStatusTimer = setTimeout(() => void refreshCursorStatus(), 600)
  })

  document.querySelector("#settings-reset").addEventListener("click", () => {
    const defaults = defaultSettings().configs[draft.provider]
    draft.configs[draft.provider] = { ...defaults }
    clearCursorStatusCache()
    statusRequest += 1
    fill()
    setTestStatus("Preset restored — remember to save.", "")
  })

  testButton().addEventListener("click", () => void runTest())

  document.querySelector("#settings-form").addEventListener("submit", (event) => {
    event.preventDefault()
    captureFields()
    setSettings(normalizeSettings(draft))
    dialog().close()
    context.onSaved?.()
    toast("Assistant settings saved.", "success")
  })

  for (const button of dialog().querySelectorAll("[data-close-dialog]")) {
    button.addEventListener("click", () => dialog().close())
  }
}

export function openSettings() {
  draft = normalizeSettings(JSON.parse(JSON.stringify(state.settings)))
  clearCursorStatusCache()
  statusRequest += 1
  fill()
  setTestStatus("", "")
  dialog().showModal()
  requestAnimationFrame(() => baseInput().focus())
}

function fill() {
  const provider = providerFor(draft)
  const config = draft.configs[draft.provider]
  const cursorMode = isCursorProvider(provider)
  providerSelect().value = draft.provider
  baseInput().value = config.baseUrl ?? ""
  modelInput().value = config.model ?? ""
  keyInput().value = config.apiKey ?? ""
  cliInput().value = config.cliPath ?? ""
  keyNote().textContent = provider.keyRequired ? "(required)" : "(optional for local)"
  baseHint().textContent = provider.hint
  temperatureInput().value = draft.temperature ?? ""
  maxTokensInput().value = draft.maxTokens ? String(draft.maxTokens) : ""
  systemInput().value = draft.systemPrompt ?? ""

  baseRow().hidden = cursorMode
  keyRow().hidden = cursorMode
  temperatureRow().hidden = cursorMode
  maxTokensRow().hidden = cursorMode
  cliRow().hidden = !cursorMode
  modelRow().classList.toggle("span-2", cursorMode)
  modelOptions().replaceChildren()

  if (cursorMode) {
    if (!modelInput().value.trim()) modelInput().value = PROVIDERS.cursor.model
    void refreshCursorStatus()
  } else {
    setCliHint("", "")
  }
  updateEndpointHint()
}

function captureFields() {
  if (!draft) return
  const id = draft.provider
  if (!draft.configs[id]) draft.configs[id] = { baseUrl: "", model: "", apiKey: "", cliPath: "" }
  draft.configs[id].baseUrl = baseInput().value.trim()
  draft.configs[id].model = modelInput().value.trim()
  draft.configs[id].apiKey = keyInput().value.trim()
  draft.configs[id].cliPath = cliInput().value.trim()
  draft.temperature = temperatureInput().value.trim()
  const tokens = Number(maxTokensInput().value)
  draft.maxTokens = Number.isFinite(tokens) && tokens > 0 ? tokens : 0
  draft.systemPrompt = systemInput().value
}

function updateEndpointHint() {
  const provider = providerFor(draft)
  if (isCursorProvider(provider)) {
    baseHint().textContent = provider.hint
    return
  }
  const config = draft?.configs?.[draft.provider]
  const url = resolveEndpoint(config?.baseUrl, provider.kind)
  if (!url) {
    baseHint().textContent = provider.hint
    return
  }
  baseHint().textContent = `POST ${url} · ${provider.hint}`
}

function setTestStatus(message, kind) {
  testStatus().textContent = message
  testStatus().className = `test-status${kind ? ` ${kind}` : ""}`
}

function setCliHint(message, kind) {
  cliHint().textContent = message
  cliHint().className = `field-hint${kind ? ` ${kind}` : ""}`
}

function populateModelOptions(models) {
  const list = modelOptions()
  list.replaceChildren()
  for (const model of models) {
    const option = document.createElement("option")
    option.value = model.id
    option.label = model.label ? `${model.label} (${model.id})` : model.id
    list.append(option)
  }
}

function applyCursorStatus(status) {
  populateModelOptions(status.models ?? [])
  if (!modelInput().value.trim()) modelInput().value = PROVIDERS.cursor.model
  if (!status.loggedIn) {
    setCliHint(
      `Found the Cursor Agent CLI ${status.version} at ${status.path}, but it is not signed in. Run “cursor-agent login” in Terminal.`,
      "fail",
    )
    return
  }
  const count = status.models?.length ?? 0
  const models = count ? ` · ${count} model${count === 1 ? "" : "s"}` : ""
  setCliHint(
    `✓ Cursor Agent CLI ${status.version} · signed in as ${status.account ?? "your account"}${models} · ${status.path}`,
    "ok",
  )
}

async function refreshCursorStatus({ force = false } = {}) {
  if (!draft || !isCursorProvider(providerFor(draft))) return null
  if (!inTauri) {
    setCliHint("The Cursor Agent CLI only works in the Sidequest desktop app.", "fail")
    return null
  }
  const cliPath = cliInput().value.trim()
  const token = ++statusRequest
  setCliHint("Looking for the Cursor Agent CLI…", "")
  try {
    const status = await fetchCursorAgentStatus(cliPath, { force })
    if (token !== statusRequest || !draft || !isCursorProvider(providerFor(draft))) return null
    applyCursorStatus(status)
    return status
  } catch (error) {
    if (token === statusRequest && draft && isCursorProvider(providerFor(draft))) {
      setCliHint(error?.message || "Could not reach the Cursor Agent CLI.", "fail")
    }
    return null
  }
}

async function runTest() {
  captureFields()
  const settings = normalizeSettings(draft)
  setTestStatus("Connecting…", "")
  testButton().disabled = true
  try {
    const reply = await testConnection(settings)
    setTestStatus(`✓ Connected — ${reply.slice(0, 90)}`, "ok")
    if (isCursorProvider(providerFor(settings))) {
      // testConnection just probed the CLI; this repaints the model list from
      // the short-lived status cache instead of running it twice.
      await refreshCursorStatus()
    }
  } catch (error) {
    setTestStatus(error?.message || "Connection failed.", "fail")
  } finally {
    testButton().disabled = false
  }
}

export function refreshSettings() {
  if (!dialog().open) return
  draft = normalizeSettings(JSON.parse(JSON.stringify(state.settings)))
  clearCursorStatusCache()
  statusRequest += 1
  fill()
}
