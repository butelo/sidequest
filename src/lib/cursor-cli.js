import { AiAbortError, AiError } from "./ai-errors.js"
import { hasImages } from "./chat-payload.js"
import { inTauri } from "./env.js"
import { configFor, DEFAULT_SYSTEM_PROMPT, providerFor } from "./providers.js"

/**
 * Cursor subscription provider.
 *
 * The desktop app runs the user's installed `cursor-agent` CLI (signed in with
 * their Cursor account) and forwards its `stream-json` events here. This is the
 * same approach the `pi-cursor-cli-provider` extension uses for Pi: no API key
 * is stored, and requests count against the Cursor plan.
 */

const MAX_PROMPT_CHARS = 200_000
const TRUNCATION_NOTE = "[Earlier conversation omitted so the prompt fits the model's context.]"
const DESKTOP_ONLY_MESSAGE =
  "The Cursor provider runs the Cursor Agent CLI, so it only works in the Sidequest desktop app."

const CLI_RUNTIME_INSTRUCTIONS = `You are running through Sidequest's Cursor CLI provider. You have no tools and no access to the reader's files or filesystem: never run commands, read files, or attempt to edit anything. Answer only from the context in this message.`

let corePromise = null

function tauriCore() {
  corePromise ??= import("@tauri-apps/api/core")
  return corePromise
}

export function isCursorCliProvider(settings) {
  return providerFor(settings)?.kind === "cursor-cli"
}

function invokeMessage(error) {
  if (typeof error === "string" && error.trim()) return error.trim()
  if (error?.message) return error.message
  return "The Cursor Agent CLI could not be started."
}

function newRunId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Build the single text prompt the CLI receives. Cursor's CLI takes one prompt
 * per invocation, so the conversation is serialised the way Pi's provider does:
 * labelled blocks, newest last.
 */
export function buildCursorPrompt({ systemPrompt, messages }) {
  const blocks = []
  const system = String(systemPrompt ?? "").trim()
  if (system) blocks.push(`[System]\n${system}`)

  for (const message of messages ?? []) {
    const content = typeof message?.content === "string" ? message.content.trim() : ""
    if (!content) continue
    blocks.push(`[${message.role === "assistant" ? "Assistant" : "User"}]\n${content}`)
  }

  if (!blocks.length) return ""
  let omitted = false
  while (blocks.length > 2 && blocks.join("\n\n").length > MAX_PROMPT_CHARS) {
    blocks.splice(1, 1)
    omitted = true
  }

  const prompt = blocks.join("\n\n")
  if (prompt.length > MAX_PROMPT_CHARS) {
    return `${prompt.slice(0, MAX_PROMPT_CHARS)}\n\n[Truncated to fit the model's context.]`
  }
  if (omitted) {
    return [blocks[0], TRUNCATION_NOTE, ...blocks.slice(1)].join("\n\n")
  }
  return prompt
}

/** Resolve the CLI, its version, the signed-in account and the model list. */
const STATUS_CACHE_MS = 5000
let statusCache = null

export function clearCursorStatusCache() {
  statusCache = null
}

export async function fetchCursorAgentStatus(cliPath, { force = false } = {}) {
  if (!inTauri) throw new AiError(DESKTOP_ONLY_MESSAGE)
  const key = cliPath?.trim() || ""
  if (!force && statusCache && statusCache.key === key && Date.now() - statusCache.at < STATUS_CACHE_MS) {
    return statusCache.value
  }
  const { invoke } = await tauriCore()
  try {
    const status = await invoke("cursor_agent_status", { cliPath: key || null })
    statusCache = { key, at: Date.now(), value: status }
    return status
  } catch (error) {
    throw new AiError(invokeMessage(error))
  }
}

export async function testCursorConnection(settings) {
  const status = await fetchCursorAgentStatus(configFor(settings).cliPath, { force: true })
  if (!status.loggedIn) {
    throw new AiError(
      `Found the Cursor Agent CLI ${status.version}, but it is not signed in. Run “cursor-agent login” in Terminal, then test again.`,
    )
  }
  const account = status.account ? ` as ${status.account}` : ""
  const count = status.models.length
  const models = count ? ` · ${count} model${count === 1 ? "" : "s"} available` : ""
  return `Cursor Agent CLI ${status.version}${account}${models}`
}

export async function streamCursorChat({ settings, messages, signal, onDelta }) {
  if (hasImages(messages)) {
    throw new AiError(
      "The Cursor CLI provider can’t receive images. Switch to OpenAI, Anthropic or another vision-capable provider in assistant settings, or describe the image in words.",
    )
  }
  const config = configFor(settings)
  const systemPrompt = `${
    settings.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT
  }\n\n${CLI_RUNTIME_INSTRUCTIONS}`
  const prompt = buildCursorPrompt({ systemPrompt, messages })
  if (!prompt.trim()) throw new AiError("There is nothing to send to the Cursor agent.")
  if (signal?.aborted) throw new AiAbortError()

  const { Channel, invoke } = await tauriCore()
  const runId = newRunId()
  const channel = new Channel()
  let answer = ""
  let settled = false
  let aborted = false
  let resolveRun
  let rejectRun

  const completion = new Promise((resolve, reject) => {
    resolveRun = resolve
    rejectRun = reject
  })
  // The run can be aborted before `invoke` resolves; keep the rejection from
  // being reported as unhandled while that request is still in flight.
  completion.catch(() => {})

  const onAbort = () => {
    aborted = true
    void invoke("cursor_agent_cancel", { runId }).catch(() => {})
    settle(rejectRun, new AiAbortError())
  }
  const cleanup = () => signal?.removeEventListener?.("abort", onAbort)
  const settle = (finish, value) => {
    if (settled) return
    settled = true
    cleanup()
    finish(value)
  }

  channel.onmessage = (message) => {
    if (settled || aborted || !message) return
    if (message.type === "delta" && typeof message.text === "string") {
      answer += message.text
      onDelta?.(message.text)
      return
    }
    if (message.type === "done") {
      settle(resolveRun, answer)
      return
    }
    if (message.type === "error") {
      settle(
        rejectRun,
        new AiError(message.message || "The Cursor agent stopped before answering."),
      )
    }
  }

  signal?.addEventListener?.("abort", onAbort, { once: true })

  try {
    await invoke("cursor_agent_start", {
      runId,
      prompt,
      model: config.model?.trim() || "auto",
      cliPath: config.cliPath?.trim() || null,
      onEvent: channel,
    })
  } catch (error) {
    settle(rejectRun, new AiError(invokeMessage(error)))
    return completion
  }

  // An abort that raced the start request could not have cancelled a run that
  // did not exist yet, so cancel it now that it does.
  if (aborted) void invoke("cursor_agent_cancel", { runId }).catch(() => {})

  const text = await completion
  if (!text.trim()) {
    throw new AiError("The Cursor agent returned an empty response. Try another model.")
  }
  return text
}

