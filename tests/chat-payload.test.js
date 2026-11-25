import assert from "node:assert/strict"
import test from "node:test"
import {
  buildAnthropicMessages,
  buildOpenAIMessages,
  hasImages,
} from "../src/lib/chat-payload.js"

const DATA_URL = "data:image/png;base64,iVBORw0KGgo="

function imageMessage(extra = {}) {
  return {
    role: "user",
    content: "What is this?",
    images: [{ mimeType: "image/png", dataUrl: DATA_URL }],
    ...extra,
  }
}

test("OpenAI messages carry images as image_url content parts", () => {
  assert.deepEqual(buildOpenAIMessages([imageMessage()]), [
    {
      role: "user",
      content: [
        { type: "text", text: "What is this?" },
        { type: "image_url", image_url: { url: DATA_URL, detail: "high" } },
      ],
    },
  ])
})

test("OpenAI text-only messages stay plain strings", () => {
  assert.deepEqual(
    buildOpenAIMessages([
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
    ]),
    [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
    ],
  )
})

test("image-only OpenAI messages omit an empty text part", () => {
  assert.deepEqual(buildOpenAIMessages([imageMessage({ content: "" })]), [
    {
      role: "user",
      content: [{ type: "image_url", image_url: { url: DATA_URL, detail: "high" } }],
    },
  ])
})

test("Anthropic messages use base64 image blocks before the text", () => {
  const [message] = buildAnthropicMessages([imageMessage()])
  assert.equal(message.role, "user")
  assert.deepEqual(message.content, [
    {
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
    },
    { type: "text", text: "What is this?" },
  ])
})

test("Anthropic messages merge consecutive same-role turns", () => {
  const messages = buildAnthropicMessages([
    { role: "user", content: "one" },
    { role: "assistant", content: "two" },
    { role: "user", content: "three" },
    { role: "user", content: "four" },
  ])
  assert.deepEqual(messages, [
    { role: "user", content: "one" },
    { role: "assistant", content: "two" },
    { role: "user", content: "three\n\nfour" },
  ])
})

test("Anthropic messages start with a user turn and skip empty content", () => {
  const messages = buildAnthropicMessages([
    { role: "assistant", content: "An orphaned answer." },
    { role: "user", content: "" },
  ])
  assert.deepEqual(messages, [
    { role: "user", content: "(The reader has not asked anything yet.)" },
    { role: "assistant", content: "An orphaned answer." },
  ])
})

test("invalid image data is ignored", () => {
  assert.equal(hasImages([imageMessage({ images: [{ dataUrl: "https://example.com/a.png" }] })]), false)
  assert.equal(hasImages([imageMessage()]), true)
  assert.equal(hasImages([]), false)
})
