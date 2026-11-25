import { defineConfig } from "vite"

// GitHub Pages project sites are served from /<repo>/, so the Pages workflow
// sets SIDEQUEST_BASE. The Tauri app and local dev always use /.
const base = process.env.SIDEQUEST_BASE || "/"

export default defineConfig({
  base,
  worker: {
    format: "es",
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1800,
  },
})
