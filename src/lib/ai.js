import { fetch as nativeFetch } from "@tauri-apps/plugin-http"
import { AiAbortError, AiError } from "./ai-errors.js"
import { buildAnthropicMessages, buildOpenAIMessages } from "./chat-payload.js"
import { isCursorCliProvider, streamCursorChat, testCursorConnection } from "./cursor-cli.js"
import { inTauri } from "./env.js"
import { configFor, DEFAULT_SYSTEM_PROMPT, providerFor, resolveEndpoint } from "./providers.js"
import {
  apiErrorMessage,
  extractContent,
  parseAnthropicEvent,
  parseOpenAIEvent,
  SseDecoder,
} from "./sse.js"

export { AiAbortError, AiError } from "./ai-errors.js"

const requestFetch = inTauri ? nativeFetch : globalThis.fetch.bind(globalThis)

export function isMissingConfiguration(settings) {
  const provider = providerFor(settings)
  const config = configFor(settings)
  if (provider.kind === "cursor-cli") {
    if (!inTauri) return "The Cursor provider needs the Sidequest desktop app."
    if (!config.model?.trim()) return "Choose a Cursor model in assistant settings."
    return null
  }
  if (!config.baseUrl?.trim()) return "Add a base URL in assistant settings."
  if (!config.model?.trim()) return "Add a model name in assistant settings."
  if (provider.keyRequired && !config.apiKey?.trim()) {
    return `Add an API key for ${provider.label} in assistant settings.`
  }
  return null
}

function buildRequest({ settings, messages, stream, systemPrompt, maxTokensOverride }) {
  const provider = providerFor(settings)
  const config = configFor(settings)
  const baseUrl = config.baseUrl?.trim()
  const model = config.model?.trim()
  const missing = isMissingConfiguration(settings)
  if (missing) throw new AiError(missing)

  const url = resolveEndpoint(baseUrl, provider.kind)
  if (!url) throw new AiError("The base URL is not valid.")

  const system = (systemPrompt ?? settings.systemPrompt)?.trim() || DEFAULT_SYSTEM_PROMPT
  const temperature =
    settings.temperature === "" || settings.temperature === null || settings.temperature === undefined
      ? null
      : Number(settings.temperature)
  const configuredTokens = Number(settings.maxTokens) || 0
  const maxTokens = maxTokensOverride ?? configuredTokens
  const headers = { "content-type": "application/json" }

  if (provider.kind === "anthropic") {
    headers["x-api-key"] = config.apiKey?.trim() ?? ""
    headers["anthropic-version"] = "2023-06-01"
    headers["anthropic-dangerous-direct-browser-access"] = "true"
    const body = {
      model,
      max_tokens: maxTokens > 0 ? maxTokens : 2048,
      system,
      messages: buildAnthropicMessages(messages),
      stream,
    }
    if (temperature !== null && Number.isFinite(temperature)) body.temperature = temperature
    return { url, headers, body, kind: "anthropic" }
  }

  if (config.apiKey?.trim()) headers.authorization = `Bearer ${config.apiKey.trim()}`
  const body = {
    model,
    messages: [{ role: "system", content: system }, ...buildOpenAIMessages(messages)],
    stream,
  }
  if (temperature !== null && Number.isFinite(temperature)) body.temperature = temperature
  if (maxTokens > 0) body[provider.maxTokensField || "max_tokens"] = maxTokens
  return { url, headers, body, kind: "openai" }
}

function networkError(error) {
  const detail = error instanceof Error ? error.message : String(error)
  if (/cors|failed to fetch|networkerror|load failed/i.test(detail)) {
    return new AiError(
      inTauri
        ? `Could not reach the provider. Check the base URL and your network connection. (${detail})`
        : `Could not reach the provider from the browser. This is often CORS — the desktop app sends requests natively and avoids it. (${detail})`,
      { cause: error },
    )
  }
  return new AiError(`Could not reach the provider. ${detail}`, { cause: error })
}

function abortError() {
  return new AiAbortError()
}

export async function streamChat({ settings, messages, signal, onDelta }) {
  if (isCursorCliProvider(settings)) {
    return streamCursorChat({ settings, messages, signal, onDelta })
  }
  const request = buildRequest({ settings, messages, stream: true })
  let response
  try {
    response = await requestFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal,
    })
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw abortError()
    throw networkError(error)
  }

  if (!response.ok) {
    const raw = await response.text().catch(() => "")
    throw new AiError(apiErrorMessage(raw, response.status), { status: response.status })
  }

  const contentType = response.headers.get("content-type") ?? ""
  if (!contentType.includes("text/event-stream")) {
    const raw = await response.text().catch(() => "")
    let payload = null
    try {
      payload = JSON.parse(raw)
    } catch {
      /* fall through */
    }
    const content = extractContent(payload, request.kind)
    if (content) {
      onDelta?.(content)
      return content
    }
    throw new AiError(
      payload
        ? apiErrorMessage(JSON.stringify(payload), response.status)
        : "The provider returned an unexpected response. Check that the base URL points at a chat completions endpoint.",
      { status: response.status },
    )
  }

  const decoder = new SseDecoder()
  const textDecoder = new TextDecoder()
  const reader = response.body.getReader()
  let full = ""
  let finished = false

  try {
    while (!finished) {
      const { value, done } = await reader.read()
      if (done) break
      const events = decoder.push(textDecoder.decode(value, { stream: true }))
      for (const event of events) {
        const parsed =
          request.kind === "anthropic" ? parseAnthropicEvent(event) : parseOpenAIEvent(event)
        if (parsed.error) throw new AiError(parsed.error)
        if (parsed.delta) {
          full += parsed.delta
          onDelta?.(parsed.delta)
        }
        if (parsed.done) {
          finished = true
          break
        }
      }
    }
    for (const event of decoder.flush()) {
      const parsed = request.kind === "anthropic" ? parseAnthropicEvent(event) : parseOpenAIEvent(event)
      if (parsed.error) throw new AiError(parsed.error)
      if (parsed.delta) {
        full += parsed.delta
        onDelta?.(parsed.delta)
      }
    }
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") throw abortError()
    if (error instanceof AiError) throw error
    throw new AiError(`The stream ended unexpectedly. ${error?.message ?? ""}`.trim(), { cause: error })
  } finally {
    reader.cancel().catch(() => {})
  }

  if (!full.trim()) {
    throw new AiError("The model returned an empty response. Try another model or provider.")
  }
  return full
}

export async function testConnection(settings) {
  if (isCursorCliProvider(settings)) return testCursorConnection(settings)
  const probe = {
    ...settings,
    systemPrompt: "You are a connectivity probe. Follow the instruction literally and answer with one word.",
  }
  const request = buildRequest({
    settings: probe,
    messages: [{ role: "user", content: 'Reply with the single word "ready" and nothing else.' }],
    stream: false,
    maxTokensOverride: 512,
  })

  let response
  try {
    response = await requestFetch(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
    })
  } catch (error) {
    throw networkError(error)
  }

  const raw = await response.text().catch(() => "")
  if (!response.ok) {
    throw new AiError(apiErrorMessage(raw, response.status), { status: response.status })
  }
  let payload = null
  try {
    payload = JSON.parse(raw)
  } catch {
    throw new AiError("The provider returned something that was not JSON. Check the base URL.")
  }
  const content = extractContent(payload, request.kind)
  if (!content.trim()) {
    throw new AiError("The provider responded, but the reply was empty. Check the model name.")
  }
  return content.trim()
}
