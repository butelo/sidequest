import assert from "node:assert/strict"
import test from "node:test"
import {
  base64FromDataUrl,
  dataUrlMime,
  estimateDataUrlBytes,
  isSupportedImageMime,
  limitImageHistory,
  MAX_DATA_URL_CHARS,
  normalizeImageMime,
  sanitizeAttachment,
} from "../src/lib/images.js"

const PNG = "data:image/png;base64,iVBORw0KGgo="

test("image MIME helpers accept common formats and the jpg alias", () => {
  assert.equal(normalizeImageMime("image/jpg"), "image/jpeg")
  assert.ok(isSupportedImageMime("image/png"))
  assert.ok(isSupportedImageMime("image/jpeg"))
  assert.ok(!isSupportedImageMime("image/svg+xml"))
  assert.equal(dataUrlMime(PNG), "image/png")
  assert.equal(base64FromDataUrl(PNG), "iVBORw0KGgo=")
  assert.ok(estimateDataUrlBytes(PNG) > 0)
})

test("sanitizeAttachment keeps valid image data and fills defaults", () => {
  const attachment = sanitizeAttachment({
    name: "diagram.png",
    dataUrl: PNG,
    width: 800,
    height: 600,
    bytes: 1234,
  })
  assert.equal(attachment.name, "diagram.png")
  assert.equal(attachment.mimeType, "image/png")
  assert.equal(attachment.dataUrl, PNG)
  assert.equal(attachment.width, 800)
  assert.equal(attachment.height, 600)
  assert.equal(attachment.omitted, false)
  assert.ok(attachment.id)
})

test("sanitizeAttachment rejects non-image data URLs", () => {
  assert.equal(sanitizeAttachment({ dataUrl: "javascript:alert(1)" }), null)
  assert.equal(sanitizeAttachment({ dataUrl: "data:text/html;base64,PHNjcmlwdD4=" }), null)
})

test("sanitizeAttachment turns oversized data URLs into omitted metadata", () => {
  const attachment = sanitizeAttachment({
    name: "huge.png",
    dataUrl: `data:image/png;base64,${"A".repeat(MAX_DATA_URL_CHARS)}`,
  })
  assert.equal(attachment.dataUrl, "")
  assert.equal(attachment.omitted, true)
  assert.equal(attachment.name, "huge.png")
})

test("limitImageHistory keeps the newest images and drops the oldest", () => {
  const oldUrl = `data:image/png;base64,${"A".repeat(100)}`
  const newUrl = `data:image/png;base64,${"B".repeat(100)}`
  const topics = [
    {
      id: "topic",
      updatedAt: 1,
      messages: [
        { id: "old", attachments: [{ id: "a1", dataUrl: oldUrl }] },
        { id: "new", attachments: [{ id: "a2", dataUrl: newUrl }] },
      ],
    },
  ]
  const limited = limitImageHistory(topics, oldUrl.length + 10)
  assert.equal(limited[0].messages[1].attachments[0].dataUrl, newUrl)
  assert.equal(limited[0].messages[0].attachments[0].dataUrl, "")
  assert.equal(limited[0].messages[0].attachments[0].omitted, true)
  // The live conversation is not mutated.
  assert.equal(topics[0].messages[0].attachments[0].dataUrl, oldUrl)
})

test("limitImageHistory prefers images in more recently updated topics", () => {
  const url = `data:image/png;base64,${"C".repeat(100)}`
  const topics = [
    { id: "older", updatedAt: 1, messages: [{ id: "m1", attachments: [{ id: "a1", dataUrl: url }] }] },
    { id: "newer", updatedAt: 2, messages: [{ id: "m2", attachments: [{ id: "a2", dataUrl: url }] }] },
  ]
  const limited = limitImageHistory(topics, url.length)
  assert.equal(limited[0].messages[0].attachments[0].dataUrl, "")
  assert.equal(limited[1].messages[0].attachments[0].dataUrl, url)
})

test("limitImageHistory leaves conversations untouched under budget", () => {
  const topics = [{ id: "t", updatedAt: 1, messages: [{ id: "m", attachments: [{ id: "a", dataUrl: PNG }] }] }]
  assert.equal(limitImageHistory(topics, 1_000_000), topics)
})
