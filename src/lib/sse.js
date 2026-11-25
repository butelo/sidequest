/**
 * Incremental Server-Sent Events decoder. Feed it decoded text chunks; it
 * returns complete events. Handles CRLF, comments, multi-line data and chunk
 * boundaries that split an event in half.
 */
export class SseDecoder {
  constructor() {
    this.buffer = ""
  }

  push(chunk) {
    this.buffer += chunk
    return this.#drain(false)
  }

  flush() {
    return this.#drain(true)
  }

  #drain(final) {
    const events = []
    const pattern = /\r?\n\r?\n/
    while (true) {
      const match = pattern.exec(this.buffer)
      if (!match) break
      const block = this.buffer.slice(0, match.index)
      this.buffer = this.buffer.slice(match.index + match[0].length)
      const event = parseSseBlock(block)
      if (event) events.push(event)
    }
    if (final && this.buffer.trim()) {
      const event = parseSseBlock(this.buffer)
      if (event) events.push(event)
      this.buffer = ""
    }
    return events
  }
}

export function parseSseBlock(block) {
  let event = "message"
  const data = []
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue
    const colon = line.indexOf(":")
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    if (field === "event") event = value
    else if (field === "data") data.push(value)
  }
  if (!data.length) return null
  return { event, data: data.join("\n") }
}

export function parseOpenAIEvent(event) {
  if (!event || event.data === "[DONE]") return { done: true }
  if (event.data.trim() === "") return {}
  let payload
  try {
    payload = JSON.parse(event.data)
  } catch {
    return {}
  }
  if (payload.error) {
    return { error: payload.error.message || payload.error || "The provider returned an error." }
  }
  const choice = payload.choices?.[0]
  if (!choice) return { done: false }
  const delta = choice.delta ?? choice.message ?? {}
  let text = delta.content
  if (Array.isArray(text)) {
    text = text.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("")
  }
  return {
    delta: typeof text === "string" ? text : "",
    done: choice.finish_reason !== null && choice.finish_reason !== undefined,
    finishReason: choice.finish_reason ?? null,
  }
}

export function parseAnthropicEvent(event) {
  if (!event) return {}
  let payload
  try {
    payload = JSON.parse(event.data)
  } catch {
    return {}
  }
  if (payload.type === "error" || payload.error) {
    return { error: payload.error?.message || "The provider returned an error." }
  }
  if (payload.type === "content_block_delta") {
    const delta = payload.delta
    if (delta?.type === "text_delta") return { delta: delta.text ?? "" }
    return {}
  }
  if (payload.type === "message_stop") return { done: true }
  if (payload.type === "message_delta" && payload.delta?.stop_reason) {
    return { done: true, finishReason: payload.delta.stop_reason }
  }
  return {}
}

export function extractContent(payload, kind) {
  if (!payload) return ""
  if (kind === "anthropic") {
    if (Array.isArray(payload.content)) {
      return payload.content
        .filter((block) => block?.type === "text")
        .map((block) => block.text ?? "")
        .join("")
    }
    return ""
  }
  const choice = payload.choices?.[0]
  const content = choice?.message?.content ?? choice?.text ?? payload.message?.content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("")
  }
  return typeof content === "string" ? content : ""
}

export function apiErrorMessage(raw, status) {
  const fallback = raw?.trim().slice(0, 600) || `The request failed with status ${status}.`
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    return fallback
  }
  const message =
    payload?.error?.message ??
    payload?.error?.error ??
    payload?.message ??
    payload?.error ??
    payload?.detail
  if (typeof message === "string" && message.trim()) return message.trim()
  return fallback
}
