# Sidequest

**A reading room for your folders.** Browse notes, Markdown, HTML, code, images and PDFs, select any passage or snapshot part of a diagram, and pull it into a conversation with an AI reading companion. Sidequest never modifies your files.

Built with the same stack as [Gale](https://github.com/butelo/galeditor): **Vite + vanilla JavaScript ES modules + Tauri 2 + CodeMirror 6**, no frontend framework.

![Sidequest with a Markdown document open and a conversation in the assistant panel](docs/conversation.png)

## What it does

### A folder, not an upload

- Open a local folder and browse it in a lazy-loading file tree.
- Search by file name across the whole folder (skipping build and dependency directories).
- Recent folders are remembered.
- Files stay where they are. The native layer authorizes the folder you opened and refuses reads outside it, including symlink escapes.

### One viewer for the documents you actually read

| Format | What you get |
| --- | --- |
| Markdown | Rendered view with typography, tables, code highlighting, front-matter chips, relative images and working links; toggle to the source. |
| HTML | Rendered in an isolated iframe through a dedicated local protocol, with the page's own CSS, scripts, fonts and assets working. Toggle to source. |
| Text & code | Read-only CodeMirror 6 editor with line numbers, syntax highlighting, search, line wrapping and copy. |
| Images | Zoom, fit-width and actual-size controls, with a checkered transparency backdrop. Send the whole image or a dragged **Snapshot** region to the companion, or OCR-scan it locally so recognised words become a selectable text layer. |
| PDF | Rendered with PDF.js, page navigation, zoom, a **real selectable text layer**, and **Snapshot** to send part of a page to the companion. |
| Everything else | A clear fallback card that opens the file in its default app. |

![The welcome screen](docs/welcome.png)

### Ask about what you are reading

Select text and use the floating toolbar, or right-click for a context menu:

- **Ask about this passage…**
- **Explain this passage**
- **What does this mean here?**
- **Ask about this document…** (whole-document context)
- **Copy passage** / **Copy file path**

You can also ask about a picture: paste a screenshot into the composer (⌘V / Ctrl+V), attach an image file with the paperclip, or drag over an image or PDF page and choose **Snapshot** to send just that region. Attachments appear as thumbnails and are stored with the conversation.

The Ask dialog shows the selected passage, takes your question, and lets you choose whether to **start a new topic** or **continue an existing one**. The conversation opens in the right-hand panel, streams the answer, and supports follow-ups, stop, copy and retry. Topics persist per folder.

Every question asked from a passage leaves a numbered **pin** beside that passage. The pin belongs to the message that asked the question, so clicking it opens the assistant on that topic and scrolls to the exact exchange. The reverse works too: click a question, or its quoted passage, in the chat to jump back to that passage — opening the document first if it is not already open. The conversation button in the document header lists every thread anchored in the open file — including whole-document questions. Pins are stored with the conversations, never in your files, so Sidequest still leaves the folder untouched.

The companion is read-only by design: it has no tools that can write, rename or delete anything.

![The Ask dialog, with new-topic and continue-topic choices](docs/ask.png)

<p align="center">
  <img src="docs/selection.png" alt="Selecting a passage shows a floating Ask toolbar" width="49%">
  <img src="docs/pdf.png" alt="Reading a PDF with selectable text" width="49%">
</p>

### Browser preview

`npm run dev` opens a fully interactive demo in the browser. Local folder access requires the desktop app; the bundled **Lantern Archive** demo works in both. AI requests from a browser can be blocked by provider CORS; the desktop app sends them through Tauri's native HTTP client. The Cursor CLI provider is desktop-only.

## Getting started

Requirements: **Node.js 22+** (Node 20.19+ works with Vite 8), and for the desktop app **Rust 1.77+** plus the [Tauri platform dependencies](https://v2.tauri.app/start/prerequisites/).

```sh
npm install
npm run dev          # browser demo at http://localhost:5173
npm run tauri:dev    # desktop app with hot reload
```

The built desktop binary also accepts a folder or a file:

```sh
Sidequest.app/Contents/MacOS/sidequest ~/Documents/notes
Sidequest.app/Contents/MacOS/sidequest ~/Documents/notes/README.md
```

With only a folder, it opens the folder's README if there is one.

Production builds:

```sh
npm run build         # static web build in dist/
npm run tauri:build   # macOS .app + .dmg (or platform equivalent)
```

The macOS app is ad-hoc signed, not notarised. On first launch, right-click the app and choose **Open**.

A GitHub Pages project site can be built with a base path:

```sh
SIDEQUEST_BASE=/sidequest/ npm run build
```

## AI setup

Open **Settings** (⌘, / Ctrl+,) and choose a provider:

| Provider | Default endpoint | Key |
| --- | --- | --- |
| Cursor — subscription | the local `cursor-agent` CLI (no HTTP endpoint) | not needed |
| OpenAI | `https://api.openai.com/v1` | required |
| Anthropic (Claude) | `https://api.anthropic.com/v1` | required |
| Ollama | `http://localhost:11434/v1` | not needed |
| LM Studio | `http://localhost:1234/v1` | not needed |
| Custom | any OpenAI-compatible `/v1/chat/completions` endpoint | depends |

For Ollama:

```sh
ollama serve
ollama pull llama3.2
```

Then set the model name to `llama3.2` and press **Test connection**. The base URL, model, API key, temperature, max response tokens and system instructions are all editable. Sidequest supports streaming for both the OpenAI-compatible and Anthropic Messages APIs.

Screenshots need a vision-capable model. OpenAI, Anthropic and most OpenAI-compatible vision models accept image input; the Cursor CLI provider is text-only, so the composer disables image attachment and explains why instead of silently dropping an image.

### Using your Cursor subscription

If you have a Cursor plan, Sidequest can use it instead of a separate API key. It takes the same approach as the [`pi-cursor-cli-provider`](https://github.com/Strus/pi-cursor-cli-provider) extension for Pi: it borrows the Cursor Agent CLI that is already signed in on your machine, so requests count against your Cursor plan.

1. Install the Cursor Agent CLI and sign in once with `cursor-agent login`. Sidequest finds it on the `PATH`, in `~/.local/bin`, and in a few other usual locations; you can also set an explicit path in Settings.
2. In **Settings**, choose **Cursor — subscription (CLI)**. The model list is discovered from your account — pick one or keep `auto`.
3. Press **Test connection**. It shows the CLI version, the signed-in account and how many models are available.

How it runs:

- Every ask starts `cursor-agent` in **Ask mode**, which is read-only: it refuses to create, edit or delete files, and refuses destructive shell commands.
- The CLI runs inside a private scratch folder in the app data directory, never inside the folder you opened, so Sidequest's promise to leave your files untouched still holds.
- The conversation is sent as one prompt and the answer streams back into the panel. **Stop** cancels the CLI process.
- Temperature and max response tokens do not apply; the CLI owns those.
- The provider needs the desktop app. The browser preview can still use the HTTP providers, subject to CORS.

No Cursor credentials are stored by Sidequest — authentication stays in the Cursor CLI's own login. The optional CLI path is the only Cursor setting kept.

### Privacy

- API keys and settings live in the webview's local storage on this device. They are **not** encrypted and are not sent anywhere except the provider you configure.
- With the Cursor provider, the prompt is handed to the local `cursor-agent` CLI, which sends it to Cursor under your Cursor account. Sidequest stores no Cursor credentials.
- Only what you ask about is sent: the selected passage, the question, any screenshots you attach or snapshot, and — if you opt in — the document context. Images are downscaled and re-encoded locally before sending, and full-document context is truncated.
- Conversations — including attached screenshots — are stored locally, per folder. When image data would exceed the local storage budget, the oldest screenshots are dropped from the saved copy:
  - macOS: the app data directory (`~/Library/Application Support/dev.sidequest.app/`)
  - Linux: `~/.local/share/dev.sidequest.app/`
  - Windows: `%APPDATA%\dev.sidequest.app\`
- Sidequest never uploads your folder and has no telemetry.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Open folder | ⌘O / Ctrl+O |
| Toggle file browser | ⌘B / Ctrl+B |
| Toggle assistant | ⌘J / Ctrl+J |
| Assistant settings | ⌘, / Ctrl+, |
| Ask about selection | ⌘⇧A / Ctrl+Shift+A |
| Focus file search | `/` |
| Send follow-up | Enter |
| Paste a screenshot into the composer | ⌘V / Ctrl+V (in the message box) |
| New line in follow-up | Shift+Enter |
| Close menu / dialog | Esc |

## Project layout

```
src/
  main.js             app wiring, panels, keyboard, drag & drop
  assistant.js        topics, streaming messages, composer
  pins.js             conversation pins in documents and the document header
  selection.js        floating selection toolbar + context menu
  dialogs.js          ask dialog, confirmations, toasts
  settings-panel.js   provider configuration
  tree.js             lazy file tree and filename search
  welcome.js          welcome / recent folders
  viewer/             dispatcher + markdown, HTML, text, image, PDF, fallback
  lib/                AI client, chat payloads, images, region capture, SSE parsing,
                      providers, paths, markdown, fs adapter, anchor matching
src-tauri/
  src/lib.rs          scoped file commands, search, conversation storage
  capabilities/       Tauri permission scopes
public/demo/          the bundled Lantern Archive demo
tests/                path, SSE, provider, chat-payload, image-attachment and anchor tests
```

The demo includes `diagrams/ocr-sample.png`. Open it and click **Extract text** to try the OCR text layer, or **Send image** / **Snapshot** to ask the companion about it; the same works for any screenshot in a folder you open and for PDF pages.

The demo file tree is generated from `public/demo/index.json`; regenerate it after changing demo files:

```sh
npm run demo:manifest
```

The demo PDF is generated from PostScript (no proprietary tooling needed):

```sh
python3 scripts/make-demo-pdf.py
```

## Development notes

- `npm test` runs the pure-logic tests with Node's built-in test runner.
- `cargo test --manifest-path src-tauri/Cargo.toml` covers path authorization, directory listing, search, text decoding and conversation storage.
- The first desktop build compiles the Rust dependency tree; later builds are incremental.
- The Tauri file commands authorize a folder on open and canonicalize every path before reading it. Files outside the opened folder are rejected.
- The PDF viewer ships standard fonts and CMaps in `public/pdfjs/` so it works offline.
- The browser demo uses the same virtual filesystem adapter as a real folder, which keeps the UI code honest in both modes.
- OCR assets live in `public/ocr/` (Tesseract worker, LSTM cores and English traineddata) so screenshots work offline.
- Rendered HTML is served from a `sidequest-web://` custom protocol rooted at the open workspace. The iframe is sandboxed to a separate origin with scripts enabled, so a local site can run normally without being able to reach Sidequest's DOM or Tauri commands. Forms, popups and top-level navigation are blocked; external CDN scripts are not loaded.

## Known limitations

- Search is by file name, not full text across documents.
- OCR for screenshots currently bundles the English Tesseract model only. It runs locally and produces a real selectable text layer; the assistant can use that text when you select it. Image input needs a vision-capable HTTP provider, and the Cursor CLI provider cannot receive screenshots.
- Rendered HTML runs page scripts in an isolated origin. Sites that depend on external CDN scripts, service workers or top-level navigation may not behave exactly as they do in a browser; use **Open in default app** for full browser fidelity.
- PDF context is extracted from the first 40 pages, and only one PDF page is rendered at a time.
- Conversation pins follow their passage by matching the quoted text, not by writing anything into your files. They are drawn inline in Markdown, text/code and PDF views; rendered HTML pages draw them inline in the desktop app and list them in the document header otherwise. If a passage is edited beyond recognition, its conversation stays reachable from the header list.
- There is no live file watching; use the refresh button in the top bar.
- Text and source views are limited to 8 MB and binary files to 64 MB. A larger HTML page still renders in the sandboxed view, because it is served straight from disk rather than read into the page; only its **Source** toggle is unavailable, and it offers **Open in default app** instead. Attached images are downscaled to a 1600 px longest edge and re-encoded before they are sent or stored.
- The app is intentionally read-only: no editing, rewriting or annotation of source files.

## License

[MIT](LICENSE). The bundled demo content is original. PDF.js is Apache-2.0, CodeMirror and marked are MIT, highlight.js is BSD-3-Clause, and DOMPurify is MPL-2.0/Apache-2.0; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
