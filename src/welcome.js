import { create } from "./lib/dom.js"
import { inTauri } from "./lib/fs.js"
import { icon } from "./lib/icons.js"
import { state } from "./state.js"

export function renderWelcome(host, ctx) {
  const base = import.meta.env.BASE_URL || "/"
  const inner = create("div", { class: "welcome-inner" })

  inner.append(
    create("div", { class: "welcome-mark" }, create("img", { src: `${base}icon.svg`, alt: "" })),
    create("h1", {}, "A reading room for ", create("em", {}, "your documents"), "."),
    create("p", {
      class: "welcome-lede",
      text: "Open a folder, read its notes, PDFs and images, then pull any passage into a conversation with an AI companion that never touches your files.",
    }),
  )

  const actions = create("div", { class: "welcome-actions" })
  actions.append(
    create(
      "button",
      { class: "button primary", type: "button", onclick: () => ctx.openFolder() },
      icon("folder-open"),
      "Open a folder",
    ),
    create(
      "button",
      { class: "button", type: "button", onclick: () => ctx.openDemo() },
      icon("book"),
      "Explore the demo project",
    ),
  )
  inner.append(actions)

  if (!inTauri) {
    inner.append(
      create(
        "div",
        { class: "welcome-empty-note" },
        create("strong", { text: "Browser preview. " }),
        "Local folders open in the desktop app. The demo project works here, and so does the assistant if your provider allows browser requests.",
      ),
    )
  } else {
    inner.append(
      create(
        "p",
        { class: "welcome-note" },
        icon("lock"),
        "Read-only by design. Sidequest never writes to the folder you open.",
      ),
    )
  }

  if (state.recent.length) {
    inner.append(create("h2", { class: "welcome-section-title", text: "Recent folders" }))
    const list = create("div", { class: "recent-list" })
    for (const item of state.recent.slice(0, 5)) {
      const button = create("button", {
        class: "recent-item",
        type: "button",
        title: item.root,
        onclick: () => ctx.openRecent(item.root),
      })
      button.append(
        create("span", { class: "recent-icon" }, icon("folder")),
        create(
          "span",
          { class: "recent-text" },
          create("strong", { text: item.name || item.root }),
          create("span", { text: item.root }),
        ),
        create("span", { class: "tree-file-icon kind-other" }, icon("arrow-right")),
      )
      list.append(button)
    }
    inner.append(list)
  }

  const features = create("div", { class: "feature-grid" })
  const cards = [
    {
      icon: "book",
      title: "Read anything",
      text: "Markdown, HTML, plain text, code, images and PDFs in one quiet viewer.",
    },
    {
      icon: "sparkles",
      title: "Select & ask",
      text: "Select a passage, right-click, and ask what it means here — or start from a quick action.",
    },
    {
      icon: "message",
      title: "Threads, not edits",
      text: "Follow-ups live in topics beside the page. Your files are never modified.",
    },
  ]
  for (const card of cards) {
    const node = create("div", { class: "feature-card" })
    node.append(
      create("span", { class: "icon" }, icon(card.icon)),
      create("strong", { text: card.title }),
      create("p", { text: card.text }),
    )
    features.append(node)
  }
  inner.append(features)

  host.replaceChildren(create("div", { class: "welcome" }, inner))
}
