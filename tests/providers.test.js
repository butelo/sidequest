import assert from "node:assert/strict"
import test from "node:test"
import {
  defaultSettings,
  normalizeSettings,
  resolveEndpoint,
} from "../src/lib/providers.js"

test("resolveEndpoint builds provider endpoints from base URLs", () => {
  assert.equal(resolveEndpoint("https://api.openai.com/v1", "openai"), "https://api.openai.com/v1/chat/completions")
  assert.equal(resolveEndpoint("https://api.openai.com", "openai"), "https://api.openai.com/v1/chat/completions")
  assert.equal(resolveEndpoint("https://api.anthropic.com/v1", "anthropic"), "https://api.anthropic.com/v1/messages")
  assert.equal(resolveEndpoint("http://localhost:11434/v1/", "openai"), "http://localhost:11434/v1/chat/completions")
  assert.equal(
    resolveEndpoint("https://openrouter.ai/api/v1/chat/completions", "openai"),
    "https://openrouter.ai/api/v1/chat/completions",
  )
})

test("normalizeSettings merges saved configs over defaults", () => {
  const defaults = defaultSettings()
  const normalized = normalizeSettings({
    provider: "ollama",
    configs: { ollama: { baseUrl: "http://localhost:9999/v1", model: "mistral" } },
    temperature: 0.4,
    maxTokens: "900",
  })
  assert.equal(normalized.provider, "ollama")
  assert.equal(normalized.configs.ollama.baseUrl, "http://localhost:9999/v1")
  assert.equal(normalized.configs.ollama.model, "mistral")
  assert.equal(normalized.configs.openai.model, defaults.configs.openai.model)
  assert.equal(normalized.temperature, "0.4")
  assert.equal(normalized.maxTokens, 900)
})

test("normalizeSettings falls back for unknown providers and bad values", () => {
  const normalized = normalizeSettings({ provider: "nope", maxTokens: -4 })
  assert.equal(normalized.provider, "openai")
  assert.equal(normalized.maxTokens, 0)
  assert.equal(normalized.systemPrompt, "")
})

test("cursor provider sits alongside the API providers", async () => {
  const { PROVIDERS, PROVIDER_ORDER, isCursorProvider } = await import("../src/lib/providers.js")
  assert.equal(PROVIDERS.cursor.kind, "cursor-cli")
  assert.equal(PROVIDERS.cursor.model, "auto")
  assert.equal(PROVIDERS.cursor.baseUrl, "")
  assert.equal(PROVIDERS.cursor.keyRequired, false)
  assert.ok(isCursorProvider(PROVIDERS.cursor))
  assert.ok(!isCursorProvider(PROVIDERS.openai))
  assert.ok(PROVIDER_ORDER.includes("cursor"))
  assert.ok(PROVIDER_ORDER.includes("openai"))
})

test("normalizeSettings keeps the Cursor CLI path and leaves API presets intact", () => {
  const normalized = normalizeSettings({
    provider: "cursor",
    configs: { cursor: { model: "composer-2.5", cliPath: "~/bin/cursor-agent" } },
  })
  assert.equal(normalized.provider, "cursor")
  assert.equal(normalized.configs.cursor.model, "composer-2.5")
  assert.equal(normalized.configs.cursor.cliPath, "~/bin/cursor-agent")
  assert.equal(normalized.configs.cursor.baseUrl, "")
  assert.equal(normalized.configs.openai.baseUrl, "https://api.openai.com/v1")
  assert.equal(normalized.configs.anthropic.model, "claude-sonnet-4-5")
})

test("normalizeSettings repairs bad cursor values", () => {
  const normalized = normalizeSettings({ provider: "cursor", configs: { cursor: { cliPath: 42 } } })
  assert.equal(normalized.configs.cursor.cliPath, "")
  assert.equal(normalized.configs.cursor.model, "auto")
})

test("image input is available to HTTP providers but not the Cursor CLI", async () => {
  const { providerSupportsImages } = await import("../src/lib/providers.js")
  assert.ok(providerSupportsImages(normalizeSettings({ provider: "openai" })))
  assert.ok(providerSupportsImages(normalizeSettings({ provider: "anthropic" })))
  assert.ok(providerSupportsImages(normalizeSettings({ provider: "custom" })))
  assert.equal(providerSupportsImages(normalizeSettings({ provider: "cursor" })), false)
})
