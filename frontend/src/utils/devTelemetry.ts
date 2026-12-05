export type UploadRouteKind = 'r2-presigned' | 'server-proxy'
export type CompressionPathKind = 'client-worker' | 'server-lambda'

export interface UploadTelemetryEntry {
  id: number
  at: string
  purpose: 'chat' | 'social' | 'avatar'
  fileName: string
  mimeType: string
  originalBytes: number
  finalBytes: number
  compressionPath: CompressionPathKind
  uploadRoute: UploadRouteKind
  fallbackReason?: string
  durationMs: number
}

export interface ClientCapabilitiesSnapshot {
  secureContext: boolean
  webWorker: boolean
  offscreenCanvas: boolean
  webpEncode: boolean
  webCodecs: boolean
  h264HardwareEncode: boolean
  webRtc: boolean
  localStorageKeys: number
  localStorageKb: number
}

const MAX_ENTRIES = 20
let seq = 0
let entries: UploadTelemetryEntry[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function recordUploadTelemetry(input: Omit<UploadTelemetryEntry, 'id' | 'at'>): void {
  entries = [
    {
      ...input,
      id: ++seq,
      at: new Date().toLocaleTimeString(),
    },
    ...entries,
  ].slice(0, MAX_ENTRIES)
  emit()
}

export function getUploadTelemetry(): UploadTelemetryEntry[] {
  return entries
}

export function clearUploadTelemetry(): void {
  entries = []
  emit()
}

export function subscribeUploadTelemetry(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function probeClientCapabilities(): Promise<ClientCapabilitiesSnapshot> {
  const secureContext = typeof window !== 'undefined' && Boolean(window.isSecureContext)
  const webWorker = typeof Worker !== 'undefined'
  const offscreenCanvas = typeof OffscreenCanvas !== 'undefined'
  const webCodecs = typeof VideoEncoder !== 'undefined'
  const webRtc = typeof RTCPeerConnection !== 'undefined'

  let webpEncode = false
  if (offscreenCanvas) {
    try {
      const c = new OffscreenCanvas(1, 1)
      c.getContext('2d')
      const b = await c.convertToBlob({ type: 'image/webp', quality: 0.8 })
      webpEncode = b.type === 'image/webp'
    } catch {
      webpEncode = false
    }
  }

  let h264HardwareEncode = false
  if (webCodecs && typeof VideoEncoder.isConfigSupported === 'function') {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec: 'avc1.640028',
        width: 1280,
        height: 720,
        bitrate: 2_500_000,
        framerate: 30,
        hardwareAcceleration: 'prefer-hardware',
      })
      h264HardwareEncode = Boolean(res.supported)
    } catch {
      h264HardwareEncode = false
    }
  }

  let localStorageKeys = 0
  let totalBytes = 0
  try {
    localStorageKeys = localStorage.length
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k) continue
      totalBytes += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2
    }
  } catch {
    // ignore storage access restrictions
  }

  return {
    secureContext,
    webWorker,
    offscreenCanvas,
    webpEncode,
    webCodecs,
    h264HardwareEncode,
    webRtc,
    localStorageKeys,
    localStorageKb: Math.round((totalBytes / 1024) * 10) / 10,
  }
}
