import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import {
  LanguageDescription,
  defaultHighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"
import { Compartment, EditorState } from "@codemirror/state"
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view"
import { copyText, create } from "../lib/dom.js"
import { icon } from "../lib/icons.js"
import { readTextFile } from "../lib/fs.js"

const wrapCompartment = new Compartment()

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
  },
  ".cm-scroller": {
    overflow: "auto",
  },
  ".cm-content": {
    caretColor: "#9a3412",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-tooltip": {
    border: "1px solid #e7e5e4",
    borderRadius: "7px",
    backgroundColor: "#fffdfa",
    color: "#1c1917",
    boxShadow: "0 8px 24px rgb(28 25 23 / 12%)",
  },
})

async function languageSupport(name) {
  const description = LanguageDescription.matchFilename(languages, name)
  if (!description) return []
  try {
    return await description.load()
  } catch {
    return []
  }
}

function withCommonExtensions(extensions) {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    search({ top: true }),
    highlightSelectionMatches(),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    syntaxHighlighting(defaultHighlightStyle),
    editorTheme,
    ...extensions,
  ]
}

export async function mountText(container, file, ctx, options = {}) {
  const text = options.text ?? (await readTextFile(file.path))
  const wrapDefault = options.wrap ?? file.kind !== "code"

  const wrapper = create("div", { class: "text-view" })
  if (text.length > 1_500_000) {
    wrapper.append(
      create(
        "div",
        { class: "text-notice" },
        icon("info"),
        create("span", {
          text: "This is a large file. Search and syntax highlighting may feel slower.",
        }),
      ),
    )
  }
  const host = create("div", { class: "text-editor" })
  wrapper.append(host)
  container.append(wrapper)

  const language = options.language ?? (await languageSupport(file.name))
  let wrap = wrapDefault
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: text,
      extensions: withCommonExtensions([
        language,
        wrapCompartment.of(wrap ? EditorView.lineWrapping : []),
      ]),
    }),
  })

  let wrapButton = null
  if (ctx.headerActions && options.showWrap !== false) {
    wrapButton = create(
      "button",
      {
        class: "icon-button tiny",
        type: "button",
        title: "Toggle line wrapping",
        "aria-label": "Toggle line wrapping",
        "aria-pressed": String(wrap),
        onclick: () => {
          wrap = !wrap
          view.dispatch({
            effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []),
          })
          wrapButton.setAttribute("aria-pressed", String(wrap))
        },
      },
      icon("wrap"),
    )
    ctx.headerActions.append(wrapButton)
  }

  if (ctx.headerActions) {
    const copyButton = create(
      "button",
      {
        class: "icon-button tiny",
        type: "button",
        title: "Copy entire file",
        "aria-label": "Copy entire file",
        onclick: async () => {
          await copyText(text)
          ctx.toast?.("Copied the file to the clipboard.")
        },
      },
      icon("copy"),
    )
    ctx.headerActions.append(copyButton)
  }

  return {
    getSelection() {
      const range = view.state.selection.main
      if (range.empty) return null
      const selected = view.state.sliceDoc(range.from, range.to).trim()
      if (!selected) return null
      const head = view.coordsAtPos(range.head)
      if (head) {
        return {
          text: selected,
          rect: {
            left: head.left,
            top: head.top,
            right: head.left,
            bottom: head.bottom,
            width: 0,
            height: head.bottom - head.top,
          },
        }
      }
      const start = view.coordsAtPos(range.from)
      const end = view.coordsAtPos(range.to)
      if (!start || !end) return null
      return {
        text: selected,
        rect: {
          left: Math.min(start.left, end.left),
          top: Math.min(start.top, end.top),
          right: Math.max(start.right, end.right),
          bottom: Math.max(start.bottom, end.bottom),
        },
      }
    },
    async getDocumentText() {
      return text
    },
    destroy() {
      view.destroy()
    },
  }
}
