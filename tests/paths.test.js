import assert from "node:assert/strict"
import test from "node:test"
import {
  basename,
  dirname,
  extname,
  fileKind,
  isWithin,
  joinPath,
  kindLabel,
  mimeFor,
  normalizePath,
  relativeTo,
} from "../src/lib/paths.js"

test("basename and dirname handle both separators", () => {
  assert.equal(basename("/Users/mara/notes/day.md"), "day.md")
  assert.equal(basename("C:\\archive\\notes\\day.md"), "day.md")
  assert.equal(dirname("/Users/mara/notes/day.md"), "/Users/mara/notes")
  assert.equal(dirname("C:\\archive\\notes\\day.md"), "C:\\archive\\notes")
  assert.equal(dirname("/readme.md"), "/")
})

test("extname ignores dotfiles and handles trailing dots", () => {
  assert.equal(extname("notes.md"), "md")
  assert.equal(extname("archive.TAR.GZ"), "gz")
  assert.equal(extname(".gitignore"), "")
  assert.equal(extname("README"), "")
})

test("normalizePath resolves dot segments on POSIX and Windows", () => {
  assert.equal(normalizePath("/a/b/../c/./d"), "/a/c/d")
  assert.equal(normalizePath("C:\\a\\b\\..\\c"), "C:\\a\\c")
  assert.equal(normalizePath("a/../../b"), "../b")
})

test("joinPath resolves relative references", () => {
  assert.equal(joinPath("/archive/notes", "../diagrams/orbit.svg"), "/archive/diagrams/orbit.svg")
  assert.equal(joinPath("C:\\archive\\notes", "..\\images\\a.png"), "C:\\archive\\images\\a.png")
  assert.equal(joinPath("/archive", "/etc/passwd"), "/etc/passwd")
  assert.equal(joinPath("/archive/notes", "day.md"), "/archive/notes/day.md")
})

test("isWithin and relativeTo respect folder boundaries", () => {
  assert.equal(isWithin("/archive", "/archive/notes/day.md"), true)
  assert.equal(isWithin("/archive", "/archive-other/day.md"), false)
  assert.equal(isWithin("/archive", "/archive"), true)
  assert.equal(relativeTo("/archive", "/archive/notes/day.md"), "notes/day.md")
  assert.equal(relativeTo("/archive", "/elsewhere/day.md"), "/elsewhere/day.md")
  assert.equal(isWithin("C:\\Archive", "c:\\archive\\notes\\day.md"), true)
})

test("fileKind classifies viewer content", () => {
  assert.equal(fileKind("README.md"), "markdown")
  assert.equal(fileKind("index.html"), "html")
  assert.equal(fileKind("diagram.SVG"), "image")
  assert.equal(fileKind("guide.pdf"), "pdf")
  assert.equal(fileKind("parse.js"), "code")
  assert.equal(fileKind("readings.csv"), "text")
  assert.equal(fileKind("notes.txt"), "text")
  assert.equal(fileKind("archive.bin"), "other")
  assert.equal(fileKind("Dockerfile"), "code")
  assert.equal(kindLabel("html"), "HTML")
  assert.equal(kindLabel("markdown"), "Markdown")
  assert.equal(mimeFor("orbit.svg"), "image/svg+xml")
  assert.equal(mimeFor("font.woff2"), "font/woff2")
})
