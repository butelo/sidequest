import assert from "node:assert/strict"
import test from "node:test"
import { collectPins, findQuoteOffset, sanitizeAnchor } from "../src/lib/anchors.js"

test("sanitizeAnchor keeps valid hints and rejects empty values", () => {
  assert.deepEqual(
    sanitizeAnchor({
      quote: "  A passage  ",
      kind: "markdown",
      line: 3,
      ch: 4,
      endLine: 3,
      endCh: 11,
    }),
    {
      quote: "  A passage  ",
      kind: "markdown",
      line: 3,
      ch: 4,
      endLine: 3,
      endCh: 11,
    },
  )
  assert.equal(sanitizeAnchor(null), null)
  assert.equal(sanitizeAnchor({ nope: true }), null)
  assert.equal(sanitizeAnchor({ quote: "x", kind: "unknown" }).kind, "")
})

test("sanitizeAnchor clamps and ignores malformed coordinates", () => {
  const anchor = sanitizeAnchor({
    quote: "page",
    kind: "pdf",
    page: 2,
    xPct: 1.4,
    yPct: -0.2,
    line: 1.5,
    ch: -1,
  })
  assert.equal(anchor.page, 2)
  assert.equal(anchor.xPct, 1)
  assert.equal(anchor.yPct, 0)
  assert.equal("line" in anchor, false)
  assert.equal("ch" in anchor, false)
})

test("findQuoteOffset matches across collapsed whitespace and case", () => {
  const text = "The quick brown\nfox jumps over the lazy dog."
  const hit = findQuoteOffset(text, "QUICK   brown fox")
  assert.ok(hit)
  assert.equal(text.slice(hit.start, hit.end).replace(/\s+/g, " ").trim(), "quick brown fox")
  assert.equal(hit.matched, true)
})

test("findQuoteOffset falls back to a safe prefix when the quote has drifted", () => {
  const text =
    "A long passage about the orbit of the lantern moon and the people who charted it."
  const hit = findQuoteOffset(
    text,
    "A long passage about the orbit of the lantern moon and the people who charted it. This sentence was added later.",
  )
  assert.ok(hit)
  assert.equal(hit.start, 0)
  assert.equal(hit.matched, false)
})

test("findQuoteOffset returns null when nothing matches", () => {
  assert.equal(findQuoteOffset("one two three", "four five six"), null)
  assert.equal(findQuoteOffset("", "anything"), null)
  assert.equal(findQuoteOffset("anything", ""), null)
})

test("collectPins gathers passage questions for one document in order", () => {
  const topics = [
    {
      id: "t1",
      title: "Explain the fox",
      docPath: "/notes/day.md",
      messages: [
        {
          id: "m1",
          role: "user",
          question: "Why?",
          excerpt: "quick brown fox",
          source: "notes/day.md",
          anchor: { quote: "quick brown fox", kind: "markdown" },
          createdAt: 10,
        },
        { id: "m2", role: "assistant", content: "Because…", createdAt: 11 },
        {
          id: "m3",
          role: "user",
          question: "And then?",
          excerpt: "",
          createdAt: 12,
        },
      ],
    },
    {
      id: "t2",
      title: "Other file",
      docPath: "/notes/other.md",
      messages: [
        {
          id: "m4",
          role: "user",
          question: "Here?",
          excerpt: "other passage",
          docPath: "/notes/other.md",
          anchor: { quote: "other passage", kind: "text", line: 2, ch: 0 },
          createdAt: 9,
        },
      ],
    },
  ]

  const pins = collectPins(topics, "/notes/day.md")
  assert.equal(pins.length, 1)
  assert.equal(pins[0].topicId, "t1")
  assert.equal(pins[0].messageId, "m1")
  assert.equal(pins[0].ordinal, 1)
  assert.equal(pins[0].path, "/notes/day.md")
  assert.equal(pins[0].quote, "quick brown fox")
})

test("collectPins understands legacy topics whose messages only have a relative source", () => {
  const topics = [
    {
      id: "t1",
      title: "Legacy",
      docPath: "/notes/day.md",
      messages: [
        {
          id: "m1",
          role: "user",
          question: "What is this?",
          excerpt: "old passage",
          source: "day.md",
          createdAt: 1,
        },
      ],
    },
  ]
  const pins = collectPins(topics, "/notes/day.md", { workspaceRoot: "/notes" })
  assert.equal(pins.length, 1)
  assert.equal(pins[0].anchor.quote, "old passage")
})

test("collectPins keeps whole-document questions and numbers pins by ask time", () => {  const topics = [
    {
      id: "t1",
      title: "Document-level",
      docPath: "/notes/day.md",
      messages: [
        {
          id: "m1",
          role: "user",
          question: "Summarise this",
          excerpt: "",
          includeDoc: true,
          docPath: "/notes/day.md",
          anchor: { quote: "", kind: "markdown" },
          createdAt: 2,
        },
        {
          id: "m2",
          role: "user",
          question: "Now this passage",
          excerpt: "second passage",
          docPath: "/notes/day.md",
          anchor: { quote: "second passage", kind: "markdown" },
          createdAt: 1,
        },
      ],
    },
  ]
  const pins = collectPins(topics, "/notes/day.md")
  assert.deepEqual(
    pins.map((pin) => [pin.messageId, pin.ordinal]),
    [
      ["m2", 1],
      ["m1", 2],
    ],
  )
})

test("collectPins follows messages asked from more than one document", () => {
  const topics = [
    {
      id: "t1",
      title: "Cross-document thread",
      docPath: "/notes/first.md",
      messages: [
        {
          id: "m1",
          role: "user",
          question: "First",
          excerpt: "first passage",
          docPath: "/notes/first.md",
          anchor: { quote: "first passage" },
          createdAt: 1,
        },
        {
          id: "m2",
          role: "user",
          question: "Second",
          excerpt: "second passage",
          docPath: "/notes/second.md",
          anchor: { quote: "second passage" },
          createdAt: 2,
        },
      ],
    },
  ]
  assert.equal(collectPins(topics, "/notes/first.md").length, 1)
  const second = collectPins(topics, "/notes/second.md")
  assert.equal(second.length, 1)
  assert.equal(second[0].topicId, "t1")
  assert.equal(second[0].messageId, "m2")
})

test("collectPins keeps legacy whole-document questions without stored anchors", () => {
  const topics = [
    {
      id: "t1",
      title: "Legacy summary",
      docPath: "/notes/day.md",
      messages: [
        {
          id: "m1",
          role: "user",
          question: "Summarise this",
          excerpt: "",
          includeDoc: true,
          createdAt: 1,
        },
      ],
    },
  ]
  const pins = collectPins(topics, "/notes/day.md")
  assert.equal(pins.length, 1)
  assert.equal(pins[0].quote, "")
  assert.equal(pins[0].messageId, "m1")
})
