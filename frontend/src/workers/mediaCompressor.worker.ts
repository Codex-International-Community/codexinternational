import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny'
import {
  IMAGE_PRESETS,
  VIDEO_PRESETS,
  fitDimensions,
  shouldAbortSlowVideoEncode,
  type MediaPurpose,
  type MediaQualityTier,
} from '../utils/mediaPresets'

type WorkerInbound =
  | {
      type: 'compress-image'
      jobId: string
      file: File
      purpose: MediaPurpose
    }
  | {
      type: 'compress-video'
      jobId: string
      file: File
      tier: MediaQualityTier
    }
  | { type: 'abort'; jobId: string }
  | { type: 'visibility'; hidden: boolean }

type WorkerOutbound =
  | { type: 'progress'; jobId: string; progress: number }
  | {
      type: 'done'
      jobId: string
      file: File
      clientCompressed: boolean
      width?: number
      height?: number
      fallbackReason?: string
    }
  | { type: 'aborted'; jobId: string }
  | { type: 'error'; jobId: string; message: string }

const activeAborts = new Map<string, () => void>()
let tabHidden = false
let tabHiddenSince = 0
let accumulatedHiddenMs = 0

let cachedWebpSupport: boolean | null = null

async function supportsWebpEncode(): Promise<boolean> {
  if (cachedWebpSupport !== null) return cachedWebpSupport
  if (typeof OffscreenCanvas === 'undefined') {
    cachedWebpSupport = false
    return false
  }
  try {
    const canvas = new OffscreenCanvas(1, 1)
    canvas.getContext('2d')
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
    cachedWebpSupport = blob.type === 'image/webp'
  } catch {
    cachedWebpSupport = false
  }
  return cachedWebpSupport
}

function replaceExtension(name: string, ext: string): string {
  const base = name.replace(/\.[^/.]+$/, '') || 'media'
  return `${base}.${ext}`
}

async function compressImageJob(jobId: string, file: File, purpose: MediaPurpose): Promise<void> {
  const preset = IMAGE_PRESETS[purpose]
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    self.postMessage({
      type: 'done',
      jobId,
      file,
      clientCompressed: false,
      fallbackReason: 'no-offscreen-canvas',
    } satisfies WorkerOutbound)
    return
  }

  let aborted = false
  activeAborts.set(jobId, () => {
    aborted = true
  })

  try {
    self.postMessage({ type: 'progress', jobId, progress: 15 } satisfies WorkerOutbound)
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    if (aborted) {
      bitmap.close()
      self.postMessage({ type: 'aborted', jobId } satisfies WorkerOutbound)
      return
    }

    const { width, height, resized } = fitDimensions(
      bitmap.width,
      bitmap.height,
      preset.maxWidth,
      preset.maxHeight,
    )

    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'no-2d-context',
      } satisfies WorkerOutbound)
      return
    }
    ctx.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()

    const useWebp = await supportsWebpEncode()
    const mimeType = useWebp ? 'image/webp' : 'image/jpeg'
    const ext = useWebp ? 'webp' : 'jpg'
    const targetBytes = Math.floor(file.size * preset.targetRatio)

    let bestBlob: Blob | null = null
    for (let i = 0; i < preset.qualitySteps.length; i++) {
      if (aborted) {
        self.postMessage({ type: 'aborted', jobId } satisfies WorkerOutbound)
        return
      }
      const quality = preset.qualitySteps[i]
      const blob = await canvas.convertToBlob({ type: mimeType, quality })
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob
      }
      const pct = 35 + Math.round(((i + 1) / preset.qualitySteps.length) * 60)
      self.postMessage({ type: 'progress', jobId, progress: pct } satisfies WorkerOutbound)
      if (bestBlob.size <= targetBytes) break
    }

    if (!bestBlob) {
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'encode-empty',
      } satisfies WorkerOutbound)
      return
    }

    // Keep original if compression did not shrink and resolution was already within bounds.
    if (!resized && bestBlob.size >= file.size) {
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: true,
        width,
        height,
      } satisfies WorkerOutbound)
      return
    }

    const outFile = new File([bestBlob], replaceExtension(file.name, ext), {
      type: bestBlob.type || mimeType,
      lastModified: file.lastModified,
    })
    self.postMessage({
      type: 'done',
      jobId,
      file: outFile,
      clientCompressed: true,
      width,
      height,
    } satisfies WorkerOutbound)
  } catch (error) {
    if (aborted) {
      self.postMessage({ type: 'aborted', jobId } satisfies WorkerOutbound)
      return
    }
    self.postMessage({
      type: 'done',
      jobId,
      file,
      clientCompressed: false,
      fallbackReason: error instanceof Error ? error.message : 'image-compress-failed',
    } satisfies WorkerOutbound)
  } finally {
    activeAborts.delete(jobId)
  }
}

async function hasHardwareH264Encoder(width: number, height: number, bitrate: number): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoEncoder.isConfigSupported !== 'function') {
    return false
  }
  const safeW = Math.max(2, Math.round(width / 2) * 2)
  const safeH = Math.max(2, Math.round(height / 2) * 2)
  try {
    const support = await VideoEncoder.isConfigSupported({
      codec: 'avc1.640028',
      width: safeW,
      height: safeH,
      bitrate,
      framerate: 30,
      hardwareAcceleration: 'prefer-hardware',
    })
    return Boolean(support.supported)
  } catch {
    return false
  }
}

async function compressVideoJob(jobId: string, file: File, tier: MediaQualityTier): Promise<void> {
  const preset = VIDEO_PRESETS[tier]
  if (file.size > preset.maxInputBytes) {
    self.postMessage({
      type: 'done',
      jobId,
      file,
      clientCompressed: false,
      fallbackReason: 'exceeds-client-size-limit',
    } satisfies WorkerOutbound)
    return
  }

  let aborted = false
  let slowFallback = false
  let conversion: Conversion | null = null

  activeAborts.set(jobId, () => {
    aborted = true
    void conversion?.cancel()
  })

  try {
    const input = new Input({
      source: new BlobSource(file),
      formats: ALL_FORMATS,
    })
    const duration = await input.computeDuration()
    if (!Number.isFinite(duration) || duration <= 0 || duration > preset.maxDurationSecs) {
      input.dispose()
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'duration-out-of-bounds',
      } satisfies WorkerOutbound)
      return
    }

    const videoTrack = await input.getPrimaryVideoTrack()
    if (!videoTrack) {
      input.dispose()
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'no-video-track',
      } satisfies WorkerOutbound)
      return
    }

    const targetHeight = Math.min(videoTrack.displayHeight || preset.maxHeight, preset.maxHeight)
    const aspect = (videoTrack.displayWidth || 1280) / Math.max(1, videoTrack.displayHeight || 720)
    const targetWidth = Math.max(2, Math.round((targetHeight * aspect) / 2) * 2)

    const hwOk = await hasHardwareH264Encoder(targetWidth, targetHeight, preset.videoBitrate)
    if (!hwOk) {
      input.dispose()
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'no-hardware-encoder',
      } satisfies WorkerOutbound)
      return
    }

    const target = new BufferTarget()
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target,
    })

    conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      video: {
        codec: 'avc',
        height: targetHeight,
        bitrate: preset.videoBitrate,
        hardwareAcceleration: 'prefer-hardware',
        forceTranscode: true,
      },
      audio: (track) => {
        if (track.codec === 'aac') return undefined // passthrough AAC
        return { codec: 'aac', bitrate: preset.audioBitrate }
      },
    })

    if (!conversion.isValid) {
      input.dispose()
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'conversion-invalid',
      } satisfies WorkerOutbound)
      return
    }

    const startedAt = performance.now()
    const hiddenBaseline = accumulatedHiddenMs

    conversion.onProgress = (progress) => {
      if (aborted || slowFallback) return
      const pct = Math.max(1, Math.min(99, Math.round(progress * 100)))
      self.postMessage({ type: 'progress', jobId, progress: pct } satisfies WorkerOutbound)

      const currentHiddenExtra = tabHidden ? performance.now() - tabHiddenSince : 0
      const activeMs = Math.max(
        0,
        performance.now() - startedAt - (accumulatedHiddenMs - hiddenBaseline) - currentHiddenExtra,
      )
      const encodedMediaSecs = progress * duration
      if (shouldAbortSlowVideoEncode(activeMs / 1000, encodedMediaSecs, preset)) {
        slowFallback = true
        void conversion?.cancel()
      }
    }

    await conversion.execute()
    input.dispose()

    if (aborted) {
      self.postMessage({ type: 'aborted', jobId } satisfies WorkerOutbound)
      return
    }
    if (slowFallback) {
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'slow-encoder-fallback',
      } satisfies WorkerOutbound)
      return
    }

    const buffer = target.buffer
    if (!buffer || buffer.byteLength === 0 || buffer.byteLength >= file.size) {
      self.postMessage({
        type: 'done',
        jobId,
        file,
        clientCompressed: false,
        fallbackReason: 'not-smaller',
      } satisfies WorkerOutbound)
      return
    }

    const outFile = new File([buffer], replaceExtension(file.name, 'mp4'), {
      type: 'video/mp4',
      lastModified: file.lastModified,
    })
    self.postMessage({
      type: 'done',
      jobId,
      file: outFile,
      clientCompressed: true,
      width: targetWidth,
      height: targetHeight,
    } satisfies WorkerOutbound)
  } catch (error) {
    if (aborted) {
      self.postMessage({ type: 'aborted', jobId } satisfies WorkerOutbound)
      return
    }
    self.postMessage({
      type: 'done',
      jobId,
      file,
      clientCompressed: false,
      fallbackReason: slowFallback
        ? 'slow-encoder-fallback'
        : error instanceof Error
          ? error.message
          : 'video-compress-failed',
    } satisfies WorkerOutbound)
  } finally {
    activeAborts.delete(jobId)
  }
}

self.onmessage = (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data
  if (msg.type === 'visibility') {
    if (msg.hidden && !tabHidden) {
      tabHidden = true
      tabHiddenSince = performance.now()
    } else if (!msg.hidden && tabHidden) {
      tabHidden = false
      accumulatedHiddenMs += Math.max(0, performance.now() - tabHiddenSince)
    }
    return
  }
  if (msg.type === 'abort') {
    activeAborts.get(msg.jobId)?.()
    return
  }
  if (msg.type === 'compress-image') {
    void compressImageJob(msg.jobId, msg.file, msg.purpose)
    return
  }
  if (msg.type === 'compress-video') {
    void compressVideoJob(msg.jobId, msg.file, msg.tier)
  }
}
