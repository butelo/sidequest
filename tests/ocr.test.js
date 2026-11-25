import assert from "node:assert/strict"
import test from "node:test"
import { parseTesseractTsv } from "../src/lib/ocr-tsv.js"

test("parseTesseractTsv extracts word boxes and reading order", () => {
  const tsv = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t",
    "5\t1\t1\t1\t1\t1\t40\t50\t90\t22\t96\tHello",
    "5\t1\t1\t1\t1\t2\t140\t50\t80\t22\t95\tworld",
    "5\t1\t1\t1\t2\t1\t40\t90\t140\t22\t93\tSecond line",
    "5\t1\t1\t1\t2\t2\t200\t90\t10\t5\t-1\t",
  ].join("\n")
  const result = parseTesseractTsv(tsv, "Hello world\nSecond line")
  assert.equal(result.words.length, 3)
  assert.deepEqual(
    result.words.map((word) => word.text),
    ["Hello", "world", "Second line"],
  )
  assert.deepEqual(
    { left: result.words[0].left, top: result.words[0].top, width: result.words[0].width },
    { left: 40, top: 50, width: 90 },
  )
  assert.equal(result.text, "Hello world\nSecond line")
})

test("parseTesseractTsv tolerates an empty or missing TSV", () => {
  assert.deepEqual(parseTesseractTsv("", "").words, [])
  assert.deepEqual(parseTesseractTsv(null, "text").words, [])
})
