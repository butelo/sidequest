import { createWorker } from "tesseract.js"

const BASE = import.meta.env.BASE_URL || "/"
const OCR_BASE = `${BASE}ocr/`
let workerPromise = null
let progressHandler = null
let queue = Promise.resolve()

function report(message) {
  if (typeof progressHandler === "function") progressHandler(message)
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker("eng", 1, {
      workerPath: `${OCR_BASE}worker.min.js`,
      corePath: `${OCR_BASE}core/`,
      langPath: `${OCR_BASE}lang/`,
      workerBlobURL: false,
      cacheMethod: "none",
      gzip: true,
      logger: (message) => report(message),
      errorHandler: (error) => console.warn("OCR worker error", error),
    }).catch((error) => {
      workerPromise = null
      throw error
    })
  }
  return workerPromise
}

/**
 * Runs Tesseract on a Blob. Queueing keeps a single worker from receiving
 * overlapping jobs while the user clicks around the image.
 */
export function recognizeImage(blob, onProgress) {
  const run = async () => {
    progressHandler = onProgress
    try {
      const worker = await getWorker()
      return await worker.recognize(blob, {}, { text: true, tsv: true })
    } finally {
      progressHandler = null
    }
  }
  const job = queue.then(run, run)
  queue = job.catch(() => {})
  return job
}

export { parseTesseractTsv } from "./ocr-tsv.js"
