export type MediaQualityTier = 'standard' | 'pro'
export type MediaPurpose = 'chat' | 'social' | 'avatar'

export interface ImagePreset {
  maxWidth: number
  maxHeight: number
  qualitySteps: readonly number[]
  targetRatio: number
  skipBelowBytes: number
}

export interface VideoPreset {
  maxHeight: number
  videoBitrate: number
  audioBitrate: number
  maxDurationSecs: number
  maxInputBytes: number
  watcherMaxRatio: number
  watcherWarmupMediaSecs: number
}

export const IMAGE_PRESETS: Record<MediaPurpose, ImagePreset> = {
  chat: {
    maxWidth: 1920,
    maxHeight: 1920,
    qualitySteps: [0.82, 0.72, 0.58],
    targetRatio: 0.8,
    skipBelowBytes: 50 * 1024,
  },
  social: {
    maxWidth: 1920,
    maxHeight: 1920,
    qualitySteps: [0.82, 0.72, 0.58],
    targetRatio: 0.8,
    skipBelowBytes: 50 * 1024,
  },
  avatar: {
    maxWidth: 512,
    maxHeight: 512,
    qualitySteps: [0.84, 0.74, 0.62],
    targetRatio: 0.85,
    skipBelowBytes: 32 * 1024,
  },
}

export const VIDEO_PRESETS: Record<MediaQualityTier, VideoPreset> = {
  standard: {
    maxHeight: 1080,
    videoBitrate: 2_500_000,
    audioBitrate: 128_000,
    maxDurationSecs: 180,
    maxInputBytes: 50 * 1024 * 1024,
    watcherMaxRatio: 1.5,
    watcherWarmupMediaSecs: 2.0,
  },
  pro: {
    maxHeight: 2160,
    videoBitrate: 8_000_000,
    audioBitrate: 192_000,
    maxDurationSecs: 300,
    maxInputBytes: 200 * 1024 * 1024,
    watcherMaxRatio: 1.5,
    watcherWarmupMediaSecs: 2.0,
  },
}

export function fitDimensions(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number; resized: boolean } {
  if (width <= 0 || height <= 0) return { width, height, resized: false }
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  if (scale >= 1) return { width, height, resized: false }
  return {
    width: Math.max(2, Math.round((width * scale) / 2) * 2),
    height: Math.max(2, Math.round((height * scale) / 2) * 2),
    resized: true,
  }
}

export function shouldAbortSlowVideoEncode(
  activeEncodeSecs: number,
  encodedMediaSecs: number,
  preset: VideoPreset,
): boolean {
  if (encodedMediaSecs < preset.watcherWarmupMediaSecs) return false
  return activeEncodeSecs / encodedMediaSecs >= preset.watcherMaxRatio
}
