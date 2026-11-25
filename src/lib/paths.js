const MARKDOWN = new Set(["md", "markdown", "mdown", "mkd", "mkdn", "mdwn"])
const TEXT = new Set(["txt", "text", "log", "csv", "tsv", "rtf", "org", "tex"])
const HTML = new Set(["html", "htm", "xhtml", "shtml"])
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "ico", "tif", "tiff"])
const CODE = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts", "json", "jsonc", "json5",
  "css", "scss", "sass", "less", "xml", "svg", "yml",
  "yaml", "toml", "ini", "cfg", "conf", "properties", "env", "sh", "bash", "zsh",
  "fish", "ps1", "bat", "cmd", "py", "pyw", "rb", "go", "rs", "java", "kt",
  "kts", "scala", "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "cs", "fs", "fsx",
  "php", "swift", "m", "mm", "sql", "graphql", "gql", "vue", "svelte", "astro",
  "mdx", "lua", "r", "jl", "dart", "ex", "exs", "erl", "hs", "clj", "cljs",
  "pl", "pm", "sol", "tf", "hcl", "dockerfile", "makefile", "cmake", "gradle",
  "lock", "gitignore", "npmrc", "editorconfig", "diff", "patch", "nginx",
])

const MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  tif: "image/tiff",
  tiff: "image/tiff",
  pdf: "application/pdf",
  html: "text/html",
  htm: "text/html",
  xhtml: "application/xhtml+xml",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  html: "text/html",
  css: "text/css",
}

const NAMED_TEXT_FILES = new Set([
  "readme", "license", "licence", "changelog", "authors", "contributing",
  "dockerfile", "makefile", "procfile", "gemfile", "rakefile", "brewfile",
  ".gitignore", ".dockerignore", ".npmrc", ".editorconfig", ".env", ".env.example",
  ".prettierrc", ".eslintrc", ".babelrc",
])

export function extname(path) {
  if (!path) return ""
  const name = basename(path)
  const dot = name.lastIndexOf(".")
  if (dot <= 0) return ""
  return name.slice(dot + 1).toLowerCase()
}

export function basename(path) {
  if (!path) return ""
  const cleaned = String(path).replace(/[\\/]+$/, "")
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] ?? ""
}

export function dirname(path) {
  if (!path) return ""
  const cleaned = String(path).replace(/[\\/]+$/, "")
  const index = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"))
  if (index === -1) return ""
  if (index === 0) return cleaned.slice(0, 1)
  if (/^[A-Za-z]:$/.test(cleaned.slice(0, index))) return cleaned.slice(0, index + 1)
  return cleaned.slice(0, index)
}

export function isAbsolutePath(path) {
  return /^([A-Za-z]:[\\/]|\\\\|\/)/.test(path ?? "")
}

export function pathSeparator(path) {
  return /\\/.test(path ?? "") && !/\//.test(path ?? "") ? "\\" : "/"
}

export function normalizePath(path) {
  if (!path) return ""
  const raw = String(path)
  const windows = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith("\\\\")
  const sep = windows ? "\\" : "/"
  let body = raw
  let prefix = ""

  if (windows) {
    if (raw.startsWith("\\\\")) {
      prefix = "\\\\"
      body = raw.slice(2)
    } else {
      prefix = raw.slice(0, 2) + "\\"
      body = raw.slice(2)
    }
  } else if (raw.startsWith("/")) {
    prefix = "/"
  }

  const parts = []
  for (const part of body.split(/[\\/]+/)) {
    if (!part || part === ".") continue
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop()
      else if (!prefix) parts.push("..")
    } else {
      parts.push(part)
    }
  }

  if (windows) {
    if (prefix === "\\\\") return `\\\\${parts.join(sep)}`
    return prefix + parts.join(sep)
  }
  return prefix + parts.join("/")
}

export function joinPath(base, relative) {
  if (!relative) return normalizePath(base)
  if (isAbsolutePath(relative)) return normalizePath(relative)
  if (!base) return normalizePath(relative)
  const sep = pathSeparator(base)
  return normalizePath(`${base}${sep}${relative}`)
}

export function isWithin(root, path) {
  if (!root || !path) return false
  const normalizedRoot = normalizePath(root).replace(/[\\/]+$/, "").toLowerCase()
  const normalizedPath = normalizePath(path).toLowerCase()
  if (normalizedRoot === normalizedPath) return true
  const sep = pathSeparator(root)
  return normalizedPath.startsWith(`${normalizedRoot}${sep}`)
}

export function relativeTo(root, path) {
  if (!isWithin(root, path)) return path
  const normalizedRoot = normalizePath(root).replace(/[\\/]+$/, "")
  return normalizePath(path).slice(normalizedRoot.length).replace(/^[\\/]+/, "")
}

export function fileKind(name) {
  const extension = extname(name)
  const lower = basename(name).toLowerCase()
  if (MARKDOWN.has(extension)) return "markdown"
  if (HTML.has(extension)) return "html"
  if (IMAGE.has(extension)) return "image"
  if (extension === "pdf") return "pdf"
  if (CODE.has(extension) || NAMED_TEXT_FILES.has(lower)) return "code"
  if (TEXT.has(extension)) return "text"
  if (!extension && NAMED_TEXT_FILES.has(lower)) return "text"
  if (!extension && /^[A-Z][A-Z0-9_-]*$/.test(basename(name)) && basename(name).length > 2) return "text"
  return "other"
}

export function kindLabel(kind) {
  switch (kind) {
    case "markdown":
      return "Markdown"
    case "text":
      return "Text"
    case "code":
      return "Code"
    case "html":
      return "HTML"
    case "image":
      return "Image"
    case "pdf":
      return "PDF"
    default:
      return "File"
  }
}

export function mimeFor(name) {
  return MIME[extname(name)] ?? "application/octet-stream"
}

export function isViewable(kind) {
  return ["markdown", "text", "code", "html", "image", "pdf"].includes(kind)
}

export function isMarkdown(name) {
  return MARKDOWN.has(extname(name))
}

export function displayExtension(name) {
  const extension = extname(name)
  return extension ? extension.toUpperCase().slice(0, 4) : "FILE"
}
