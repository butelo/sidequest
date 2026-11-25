/**
 * A drag-to-select overlay for taking a snapshot of part of a rendered page.
 * The host element must be positioned (the image stage and PDF page wrapper
 * already are). Coordinates are reported in the host's CSS pixels.
 */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function startRegionCapture(host, { onSelect, onCancel, onHint } = {}) {
  if (!host) return { destroy() {} }

  let active = true
  let start = null
  let current = null

  const overlay = document.createElement("div")
  overlay.className = "region-capture"
  overlay.setAttribute("aria-hidden", "true")
  const selection = document.createElement("div")
  selection.className = "region-selection"
  selection.hidden = true
  overlay.append(selection)

  function cleanup() {
    if (!active) return
    active = false
    overlay.remove()
    document.removeEventListener("keydown", onKeyDown, true)
    onHint?.("")
  }

  function cancel(message) {
    if (!active) return
    cleanup()
    onCancel?.(message)
  }

  function point(event) {
    const bounds = host.getBoundingClientRect()
    return {
      x: clamp(event.clientX - bounds.left, 0, bounds.width),
      y: clamp(event.clientY - bounds.top, 0, bounds.height),
    }
  }

  function normalizedRect() {
    if (!start || !current) return null
    const left = Math.min(start.x, current.x)
    const top = Math.min(start.y, current.y)
    return {
      left,
      top,
      width: Math.abs(current.x - start.x),
      height: Math.abs(current.y - start.y),
    }
  }

  function paint() {
    const rectangle = normalizedRect()
    if (!rectangle) return
    selection.hidden = false
    selection.style.left = `${rectangle.left}px`
    selection.style.top = `${rectangle.top}px`
    selection.style.width = `${rectangle.width}px`
    selection.style.height = `${rectangle.height}px`
  }

  function onKeyDown(event) {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    cancel("Snapshot cancelled.")
  }

  overlay.addEventListener("pointerdown", (event) => {
    if (!active || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    start = point(event)
    current = start
    paint()
    try {
      overlay.setPointerCapture(event.pointerId)
    } catch {
      /* synthetic events do not have a capture target */
    }
  })

  overlay.addEventListener("pointermove", (event) => {
    if (!active || !start) return
    event.preventDefault()
    current = point(event)
    paint()
  })

  overlay.addEventListener("pointerup", (event) => {
    if (!active || !start) return
    event.preventDefault()
    event.stopPropagation()
    current = point(event)
    const rectangle = normalizedRect()
    cleanup()
    if (!rectangle || rectangle.width < 8 || rectangle.height < 8) {
      onCancel?.("Drag over a region to snapshot it.")
      return
    }
    onSelect?.(rectangle)
  })

  overlay.addEventListener("pointercancel", () => cancel("Snapshot cancelled."))

  document.addEventListener("keydown", onKeyDown, true)
  host.append(overlay)
  onHint?.("Drag over a region · Esc to cancel")

  return { destroy: cleanup }
}
