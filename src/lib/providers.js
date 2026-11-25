export const PROVIDER_ORDER = ["cursor", "openai", "anthropic", "ollama", "lmstudio", "custom"]

export const PROVIDERS = {
  cursor: {
    id: "cursor",
    label: "Cursor — subscription (CLI)",
    kind: "cursor-cli",
    baseUrl: "",
    model: "auto",
    keyRequired: false,
    desktopOnly: true,
    hint: "Uses the Cursor Agent CLI and your Cursor login. No API key; runs on your Cursor plan in read-only Ask mode. Text only — screenshots need an HTTP vision provider.",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    kind: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    keyRequired: true,
    maxTokensField: "max_completion_tokens",
    hint: "Platform API key from platform.openai.com.",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic (Claude)",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    keyRequired: true,
    hint: "Messages API key from console.anthropic.com.",
  },
  ollama: {
    id: "ollama",
    label: "Ollama — local",
    kind: "openai",
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.2",
    keyRequired: false,
    maxTokensField: "max_tokens",
    hint: "Run `ollama serve` and pull a model first, e.g. `ollama pull llama3.2`.",
  },
  lmstudio: {
    id: "lmstudio",
    label: "LM Studio — local",
    kind: "openai",
    baseUrl: "http://localhost:1234/v1",
    model: "local-model",
    keyRequired: false,
    maxTokensField: "max_tokens",
    hint: "Start the local server in LM Studio (Developer → Local Server).",
  },
  custom: {
    id: "custom",
    label: "Custom — OpenAI-compatible",
    kind: "openai",
    baseUrl: "",
    model: "",
    keyRequired: false,
    maxTokensField: "max_tokens",
    hint: "Any /v1/chat/completions endpoint: OpenRouter, Groq, vLLM, LiteLLM…",
  },
}

export function isCursorProvider(provider) {
  return provider?.kind === "cursor-cli"
}

// The HTTP providers can all carry image content parts; whether the chosen
// model actually looks at them is up to the provider. The Cursor CLI takes a
// single text prompt, so it cannot receive screenshots at all.
export function providerSupportsImages(settings) {
  return providerFor(settings).kind !== "cursor-cli"
}

export const DEFAULT_SYSTEM_PROMPT = `You are Sidequest, a careful reading companion inside a local document viewer. The user is reading their own files and asks about particular passages.

Your job is to help them understand what they are reading: explain, clarify, define terms in context, summarize, surface assumptions, and point out ambiguities or connections.

How to answer:
- Ground your answer in the passage, document context and images you are given. Distinguish clearly between what the text says and what you are inferring.
- The reader may attach screenshots, image files, or a selected region of a diagram. Read the image carefully, describe only what is visible, and say plainly when a label or detail is too small or cropped to read. Never guess text that is not legible.
- If the passage does not contain enough information, say so plainly and suggest what to look for. Never invent citations, facts, or quotations.
- Quote short phrases from the passage when it helps anchor the explanation.
- Be concise by default. Expand only when the question calls for depth.
- Use Markdown for structure, but do not bury a short answer in headings.
- Respond in the language of the user's question.
- You cannot modify, save, or edit the user's files. If asked to rewrite or edit, explain that Sidequest is read-only and offer an explanation instead.`

export function defaultSettings() {
  const configs = {}
  for (const id of PROVIDER_ORDER) {
    const provider = PROVIDERS[id]
    configs[id] = { baseUrl: provider.baseUrl, model: provider.model, apiKey: "", cliPath: "" }
  }
  return {
    version: 1,
    provider: "openai",
    configs,
    temperature: "",
    maxTokens: 0,
    systemPrompt: "",
  }
}

export function normalizeSettings(raw) {
  const fallback = defaultSettings()
  if (!raw || typeof raw !== "object") return fallback
  const provider = PROVIDER_ORDER.includes(raw.provider) ? raw.provider : fallback.provider
  const configs = {}
  for (const id of PROVIDER_ORDER) {
    const saved = raw.configs?.[id] ?? {}
    configs[id] = {
      baseUrl: typeof saved.baseUrl === "string" ? saved.baseUrl : fallback.configs[id].baseUrl,
      model: typeof saved.model === "string" ? saved.model : fallback.configs[id].model,
      apiKey: typeof saved.apiKey === "string" ? saved.apiKey : "",
      cliPath: typeof saved.cliPath === "string" ? saved.cliPath : "",
    }
  }
  const tokens = Number(raw.maxTokens)
  return {
    version: 1,
    provider,
    configs,
    temperature: raw.temperature === null || raw.temperature === undefined ? "" : String(raw.temperature),
    maxTokens: Number.isFinite(tokens) && tokens > 0 ? tokens : 0,
    systemPrompt: typeof raw.systemPrompt === "string" ? raw.systemPrompt : "",
  }
}

export function providerFor(settings) {
  return PROVIDERS[settings.provider] ?? PROVIDERS.custom
}

export function configFor(settings) {
  return settings.configs[settings.provider] ?? settings.configs.custom
}

export function resolveEndpoint(baseUrl, kind) {
  let url = String(baseUrl ?? "").trim().replace(/\/+$/, "")
  if (!url) return ""
  if (kind === "anthropic") {
    if (url.endsWith("/messages")) return url
    if (!/\/v\d+(\/|$)/.test(url)) url += "/v1"
    return `${url}/messages`
  }
  if (url.endsWith("/chat/completions")) return url
  if (!/\/v\d+(\/|$)/.test(url)) url += "/v1"
  return `${url}/chat/completions`
}
