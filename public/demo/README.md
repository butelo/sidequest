---
title: The Lantern Archive
subtitle: A field guide to noticing
author: Mara Voss
date: 2026-10-14
tags: [archive, attention, field-notes]
status: living document
---

> A lantern does not remove the dark. It gives the dark a shape.
>
> — field note, undated

The Lantern Archive is a small, stubborn observatory for watching what people notice. It is not a museum of facts. It is a record of the moment just before a fact becomes one: the glance that lingered, the question somebody wrote in a margin, the thing that was almost said.

Everything here began as a question. The archive keeps the question and the answer together, because the question is usually the more honest of the two.

## What is kept here

Each entry is filed under a **station** — a place, a habit, or a person where attention gathers. A station is not a topic. A topic can be closed; a station keeps receiving.

| Station | Keeper | What it watches |
| --- | --- | --- |
| The north window | Mara | Weather, arrivals, the hour before lamps |
| The reading room | Ivo | Marginalia and unfinished sentences |
| The lower garden | Sena | Growth that happens without being observed |
| The post box | — | Letters that arrive years late |

The archive has one rule: **describe before you explain.** An entry that begins with an explanation is sent back.

## How to read an entry

1. Read the observation exactly as it was written.
2. Notice which detail the writer chose to put first.
3. Ask what the entry is *not* saying.
4. Only then read the commentary.

This order matters. Most misunderstandings come from reading someone's conclusion before their view.

### A note on the readings

The station instruments record three things: the hour, the quality of light, and the number of people present. The last value is the least reliable. People arrive and leave without telling the instrument.

```js
const readings = parseLanterns(archiveText)

for (const reading of readings.filter((row) => row.light === "amber")) {
  console.log(`${reading.hour}: ${reading.people} present`)
}
```

## The shape of the archive

The stations are arranged in a loose orbit around the reading room. Nothing is at the centre, which is the point — the centre is wherever the reader is standing.

![Orbit of stations around the reading room](../diagrams/orbit.svg)

## Open questions

- [x] Transcribe the north window log
- [x] Reconcile the two versions of the garden entry
- [ ] Ask Ivo what he meant by *the useful part of the dark*
- [ ] Decide whether the post box is a station or a joke

Related: [Observatory log](notes/observatory-log.md) · [Glossary](notes/glossary.md) · [Field guide (PDF)](docs/field-guide.pdf) · [Letter to Mara](letters/letter-to-mara.md)

---

*Maintained by the reading room. Last reviewed 14 October 2026.*
