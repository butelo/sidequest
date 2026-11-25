import assert from "node:assert/strict"
import test from "node:test"
import {
  apiErrorMessage,
  extractContent,
  parseAnthropicEvent,
  parseOpenAIEvent,
  SseDecoder,
} from "../src/lib/sse.js"

test("SseDecoder reassembles events split across arbitrary chunks", () => {
  const decoder = new SseDecoder()
  const events = []
  const chunks = ["data: {\"a\":", "1}\n\ndata: hel", "lo\n\n", "data: [DONE]\n\n"]
  for (const chunk of chunks) events.push(...decoder.push(chunk))
  assert.deepEqual(events, [
    { event: "message", data: '{"a":1}' },
    { event: "message", data: "hello" },
    { event: "message", data: "[DONE]" },
  ])
})

test("SseDecoder handles CRLF, comments and multi-line data", () => {
  const decoder = new SseDecoder()
  const events = decoder.push(": keepalive\r\nevent: delta\r\ndata: line one\r\ndata: line two\r\n\r\n")
  assert.deepEqual(events, [{ event: "delta", data: "line one\nline two" }])
})

test("SseDecoder flushes a final unterminated event", () => {
  const decoder = new SseDecoder()
  assert.deepEqual(decoder.push("data: tail"), [])
  assert.deepEqual(decoder.flush(), [{ event: "message", data: "tail" }])
})

test("parseOpenAIEvent extracts content deltas and completion", () => {
  assert.deepEqual(
    parseOpenAIEvent({ data: JSON.stringify({ choices: [{ delta: { content: "hello" } }] }) }),
    { delta: "hello", done: false, finishReason: null },
  )
  assert.deepEqual(
    parseOpenAIEvent({ data: JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) }),
    { delta: "", done: true, finishReason: "stop" },
  )
  assert.equal(parseOpenAIEvent({ data: "[DONE]" }).done, true)
  assert.match(
    parseOpenAIEvent({ data: JSON.stringify({ error: { message: "bad key" } }) }).error,
    /bad key/,
  )
})

test("parseAnthropicEvent extracts text deltas and stop events", () => {
  assert.deepEqual(
    parseAnthropicEvent({
      data: JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "hi" } }),
    }),
    { delta: "hi" },
  )
  assert.equal(parseAnthropicEvent({ data: JSON.stringify({ type: "message_stop" }) }).done, true)
  assert.match(
    parseAnthropicEvent({
      data: JSON.stringify({ type: "error", error: { message: "overloaded" } }),
    }).error,
    /overloaded/,
  )
})

test("extractContent handles OpenAI and Anthropic shapes", () => {
  assert.equal(
    extractContent({ choices: [{ message: { content: "answer" } }] }, "openai"),
    "answer",
  )
  assert.equal(
    extractContent({ content: [{ type: "text", text: "one" }, { type: "text", text: " two" }] }, "anthropic"),
    "one two",
  )
})

test("apiErrorMessage finds provider messages", () => {
  assert.equal(apiErrorMessage(JSON.stringify({ error: { message: "Invalid model" } }), 400), "Invalid model")
  assert.equal(apiErrorMessage("plain failure", 500), "plain failure")
  assert.equal(apiErrorMessage("", 500), "The request failed with status 500.")
})
