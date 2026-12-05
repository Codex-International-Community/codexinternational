import { IMAGE_PRESETS, type MediaPurpose, type MediaQualityTier } from './mediaPresets'

export interface CompressMediaOptions {
  purpose: MediaPurpose
  tier?: MediaQualityTier
  signal?: AbortSignal
  onProgress?: (percent: number, detail?: string) => void
}

export interface CompressMediaResult {
  file: File
  clientCompressed: boolean
  fallbackReason?: string
}

interface PendingJob {
  resolve: (result: CompressMediaResult) => void
  reject: (reason: unknown) => void
  onProgress?: (percent: number, detail?: string) => void
  originalFile: File
}

let sharedWorker: Worker | null = null
const pendingJobs = new Map<string, PendingJob>()
let jobCounter = 0

let activeImageJobs = 0
let activeVideoJobs = 0
const imageQueue: Array<() => void> = []
const videoQueue: Array<() => void> = []

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (sharedWorker) return sharedWorker
  try {
    sharedWorker = new Worker(
      new URL('../workers/mediaCompressor.worker.ts', import.meta.url),
      { type: 'module' },
    )
    sharedWorker.onmessage = (event: MessageEvent) => {
      const msg = event.data
      const job = pendingJobs.get(msg.jobId)
      if (!job) return
      if (msg.type === 'progress') {
        job.onProgress?.(msg.progress)
        return
      }
      pendingJobs.delete(msg.jobId)
      if (msg.type === 'aborted') {
        job.reject(new DOMException('Media compression cancelled.', 'AbortError'))
        return
      }
      if (msg.type === 'error') {
        job.resolve({
          file: job.originalFile,
          clientCompressed: false,
          fallbackReason: msg.message,
        })
        return
      }
      if (msg.type === 'done') {
        if (msg.fallbackReason) {
          job.onProgress?.(100, 'Switching to server compression…')
        }
        job.resolve({
          file: msg.file,
          clientCompressed: Boolean(msg.clientCompressed),
          fallbackReason: msg.fallbackReason,
        })
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        sharedWorker?.postMessage({ type: 'visibility', hidden: document.hidden })
      })
    }
    return sharedWorker
  } catch {
    return null
  }
}

async function isAnimatedWebp(file: File): Promise<boolean> {
  if (file.type !== 'image/webp') return false
  try {
    const header = new Uint8Array(await file.slice(0, 64).arrayBuffer())
    const text = new TextDecoder('ascii').decode(header)
    return text.includes('ANIM')
  } catch {
    return false
  }
}

function acquireSlot(kind: 'image' | 'video'): Promise<() => void> {
  const limit = kind === 'video' ? 1 : 2
  const queue = kind === 'video' ? videoQueue : imageQueue
  const isBusy = () => (kind === 'video' ? activeVideoJobs >= limit : activeImageJobs >= limit)
  const inc = () => {
    if (kind === 'video') activeVideoJobs++
    else activeImageJobs++
  }
  const dec = () => {
    if (kind === 'video') activeVideoJobs--
    else activeImageJobs--
    const next = queue.shift()
    if (next) next()
  }

  if (!isBusy()) {
    inc()
    return Promise.resolve(dec)
  }
  return new Promise<() => void>((resolve) => {
    queue.push(() => {
      inc()
      resolve(dec)
    })
  })
}

export async function compressMediaInWorker(
  file: File,
  options: CompressMediaOptions,
): Promise<CompressMediaResult> {
  const { purpose, tier = 'standard', signal, onProgress } = options
  if (signal?.aborted) {
    throw new DOMException('Media compression cancelled.', 'AbortError')
  }

  const isImage = file.type.startsWith('image/')
  const isVideo = file.type.startsWith('video/')
  if (!isImage && !isVideo) {
    return { file, clientCompressed: false, fallbackReason: 'unsupported-type' }
  }

  if (isImage) {
    if (file.type === 'image/gif' || file.type === 'image/svg+xml' || await isAnimatedWebp(file)) {
      return { file, clientCompressed: false, fallbackReason: 'animated-or-vector' }
    }
    if (file.size < IMAGE_PRESETS[purpose].skipBelowBytes) {
      return { file, clientCompressed: false, fallbackReason: 'below-min-size' }
    }
  }

  const worker = getWorker()
  if (!worker) {
    return { file, clientCompressed: false, fallbackReason: 'no-worker' }
  }

  const release = await acquireSlot(isVideo ? 'video' : 'image')
  if (signal?.aborted) {
    release()
    throw new DOMException('Media compression cancelled.', 'AbortError')
  }

  const jobId = `job-${++jobCounter}`
  try {
    return await new Promise<CompressMediaResult>((resolve, reject) => {
      const onAbort = () => {
        worker.postMessage({ type: 'abort', jobId })
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      pendingJobs.set(jobId, {
        originalFile: file,
        onProgress,
        resolve: (res) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(res)
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
      })

      if (isImage) {
        worker.postMessage({ type: 'compress-image', jobId, file, purpose })
      } else {
        worker.postMessage({ type: 'compress-video', jobId, file, tier })
      }
    })
  } finally {
    release()
  }
}
