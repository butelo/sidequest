export const OCR_VERSION = 1

/**
 * Tesseract's TSV output is one line per layout level. Level 5 is a word and
 * gives us left/top/width/height directly in source-image pixels.
 */
export function parseTesseractTsv(tsv, fallbackText = "") {
  const words = []
  if (typeof tsv === "string") {
    for (const line of tsv.split(/\r?\n/)) {
      if (!line) continue
      const columns = line.split("\t")
      if (columns.length < 12) continue
      if (Number(columns[0]) !== 5) continue
      const text = columns.slice(11).join("\t").trim()
      if (!text) continue
      const left = Number(columns[6])
      const top = Number(columns[7])
      const width = Number(columns[8])
      const height = Number(columns[9])
      const confidence = Number(columns[10])
      if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue
      words.push({
        text,
        left,
        top,
        width,
        height,
        confidence: Number.isFinite(confidence) ? confidence : 0,
        page: Number(columns[1]) || 1,
        block: Number(columns[2]) || 0,
        paragraph: Number(columns[3]) || 0,
        line: Number(columns[4]) || 0,
        order: Number(columns[5]) || 0,
      })
    }
  }
  words.sort(
    (left, right) =>
      left.page - right.page ||
      left.block - right.block ||
      left.paragraph - right.paragraph ||
      left.line - right.line ||
      left.order - right.order,
  )
  return {
    version: OCR_VERSION,
    text: String(fallbackText || "").trim(),
    words,
  }
}
