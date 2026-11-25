import assert from "node:assert/strict"
import test from "node:test"
import { buildCursorPrompt, streamCursorChat } from "../src/lib/cursor-cli.js"
import { defaultSettings } from "../src/lib/providers.js"

test("buildCursorPrompt serialises labelled blocks in order", () => {
  const prompt = buildCursorPrompt({
    systemPrompt: "Be brief.",
    messages: [
      { role: "user", content: "Source: notes/day.md\n\nQuestion: What is this?" },
      { role: "assistant", content: "A day note." },
      { role: "user", content: "And this passage?" },
    ],
  })
  assert.equal(
    prompt,
    [
      "[System]\nBe brief.",
      "[User]\nSource: notes/day.md\n\nQuestion: What is this?",
      "[Assistant]\nA day note.",
      "[User]\nAnd this passage?",
    ].join("\n\n"),
  )
})

test("buildCursorPrompt skips empty content and omits a blank system block", () => {
  const prompt = buildCursorPrompt({
    systemPrompt: "   ",
    messages: [
      { role: "user", content: "" },
      { role: "assistant", content: "   " },
      { role: "user", content: "Only this." },
    ],
  })
  assert.equal(prompt, "[User]\nOnly this.")
  assert.equal(buildCursorPrompt({ systemPrompt: "", messages: [] }), "")
})

test("buildCursorPrompt drops the oldest turns when the prompt is too long", () => {
  const huge = "context ".repeat(40_000)
  const prompt = buildCursorPrompt({
    systemPrompt: "System instructions.",
    messages: [
      { role: "user", content: huge },
      { role: "assistant", content: "An answer." },
      { role: "user", content: "Question: the newest one." },
    ],
  })
  assert.ok(prompt.length <= 200_000 + 200, `prompt length ${prompt.length}`)
  assert.ok(prompt.startsWith("[System]\nSystem instructions."))
  assert.ok(prompt.includes("Question: the newest one."))
  assert.ok(!prompt.includes("context context context"))
  assert.ok(prompt.includes("omitted"))
})

test("buildCursorPrompt truncates as a last resort and keeps the system block", () => {
  const prompt = buildCursorPrompt({
    systemPrompt: "System instructions.",
    messages: [{ role: "user", content: "x".repeat(260_000) }],
  })
  assert.ok(prompt.length <= 200_000 + 60, `prompt length ${prompt.length}`)
  assert.ok(prompt.startsWith("[System]\nSystem instructions."))
  assert.ok(prompt.includes("Truncated"))
})

test("buildCursorPrompt truncates a single oversized message", () => {
  const prompt = buildCursorPrompt({
    systemPrompt: "",
    messages: [{ role: "user", content: "y".repeat(260_000) }],
  })
  assert.ok(prompt.length <= 200_000 + 60, `prompt length ${prompt.length}`)
  assert.ok(prompt.includes("Truncated"))
})

test("streamCursorChat refuses image input with a clear message", async () => {
  await assert.rejects(
    streamCursorChat({
      settings: defaultSettings(),
      messages: [
        {
          role: "user",
          content: "What is this?",
          images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }],
        },
      ],
    }),
    /can’t receive images/,
  )
})
