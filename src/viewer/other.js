import { create, formatBytes } from "../lib/dom.js"
import { icon } from "../lib/icons.js"
import { kindLabel } from "../lib/paths.js"

export async function mountOther(container, file, ctx) {
  const wrapper = create("div", { class: "other-view" })
  const card = create("div", { class: "other-card" })
  card.append(
    create("div", { class: "other-icon" }, icon("file")),
    create("h2", { text: file.name }),
    create("p", {
      text: `This ${kindLabel(file.kind).toLowerCase()} file is ${formatBytes(
        file.size,
      )}. Sidequest previews text, Markdown, images and PDFs, so this one opens in its default app.`,
    }),
  )

  const actions = create("div", { class: "other-actions" })
  const open = create(
    "button",
    {
      class: "button primary",
      type: "button",
      onclick: () => ctx.openExternally?.(file.path),
    },
    icon("external"),
    "Open in default app",
  )
  actions.append(open)
  if (!ctx.isDemo) {
    actions.append(
      create(
        "button",
        {
          class: "button ghost",
          type: "button",
          onclick: () => ctx.reveal?.(file.path),
        },
        icon("locate"),
        "Reveal",
      ),
    )
  }
  card.append(actions)
  wrapper.append(card)
  container.append(wrapper)

  return {
    async getDocumentText() {
      return null
    },
    destroy() {},
  }
}
