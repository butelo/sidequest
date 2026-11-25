#!/usr/bin/env node
// Builds public/demo/index.json, the virtual folder tree the browser build
// reads. The desktop app never uses it, but keeping it generated means the
// demo behaves exactly like a real folder in both modes.
import { readdir, stat, writeFile } from "node:fs/promises"
import { join, relative, sep } from "node:path"

const root = new URL("../public/demo/", import.meta.url).pathname
const files = []

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === "index.json" || entry.name === ".DS_Store") continue
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      await walk(full)
    } else if (entry.isFile()) {
      const info = await stat(full)
      files.push({
        path: relative(root, full).split(sep).join("/"),
        size: info.size,
        modified: Math.round(info.mtimeMs),
      })
    }
  }
}

await walk(root)
files.sort((left, right) => left.path.localeCompare(right.path))
const manifest = { name: "The Lantern Archive", generatedAt: new Date().toISOString(), files }
await writeFile(join(root, "index.json"), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`demo manifest: ${files.length} files`)
