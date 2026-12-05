import { Icon } from './Icon'

export type UploadProgressStatus = 'compressing' | 'uploading' | 'processing' | 'complete' | 'error'

interface UploadProgressProps {
  label: string
  progress: number
  phase: UploadProgressStatus
  statusDetail?: string
  error?: string
  previewUrl?: string
  mediaType?: string
  onRetry?: () => void
  onCancel?: () => void
}

function formatFileKind(mediaType?: string): string {
  if (mediaType?.startsWith('video/')) return 'VIDEO'
  if (mediaType === 'image/gif') return 'GIF'
  if (mediaType?.startsWith('image/')) return 'PHOTO'
  return 'FILE'
}

export function UploadProgress({
  label,
  progress,
  phase,
  statusDetail,
  error,
  previewUrl,
  mediaType,
  onRetry,
  onCancel,
}: UploadProgressProps) {
  const safeProgress = Math.max(0, Math.min(100, Math.round(progress)))
  const kind = formatFileKind(mediaType)
  const isVideo = mediaType?.startsWith('video/')
  const hasVisualPreview = Boolean(previewUrl && (isVideo || mediaType?.startsWith('image/')))
  const canCancel = Boolean(onCancel && (phase === 'compressing' || phase === 'uploading'))
  const statusText = statusDetail
    || (phase === 'compressing'
      ? `Compressing ${kind.toLowerCase()}…`
      : phase === 'uploading'
        ? `Uploading ${kind.toLowerCase()}`
        : phase === 'processing'
          ? `Finishing ${kind.toLowerCase()}…`
          : phase === 'complete'
            ? `${kind === 'PHOTO' ? 'Photo' : kind === 'VIDEO' ? 'Video' : kind} uploaded`
            : `Could not upload ${kind.toLowerCase()}`)

  return (
    <div className={`upload-progress upload-progress--${phase}`} role={phase === 'error' ? 'alert' : 'status'} aria-live="polite">
      <div className="upload-progress-main">
        {hasVisualPreview && (
          <div className={`upload-progress-preview upload-progress-preview--${isVideo ? 'video' : 'image'}`}>
            {isVideo ? (
              <>
                <video
                  src={previewUrl}
                  muted
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={(event) => {
                    const video = event.currentTarget
                    if (Number.isFinite(video.duration) && video.duration > 0) {
                      video.currentTime = Math.min(0.12, video.duration / 2)
                    }
                  }}
                  onSeeked={(event) => event.currentTarget.pause()}
                />
                <span className="upload-progress-video-mark" aria-hidden="true">▶</span>
              </>
            ) : (
              <img src={previewUrl} alt={`Preview of ${label}`} />
            )}
            <span className="upload-progress-kind">{kind}</span>
          </div>
        )}

        <div className="upload-progress-content">
          <div className="upload-progress-heading">
            <span className="upload-progress-indicator" aria-hidden="true">
              {phase === 'complete' ? '✓' : phase === 'error' ? '!' : ''}
            </span>
            <span className="upload-progress-copy">
              <strong title={label}>{label}</strong>
              <small>{error || statusText}</small>
            </span>
            <span className="upload-progress-value" aria-hidden="true">{safeProgress}%</span>
            {canCancel && (
              <button
                type="button"
                className="upload-progress-cancel"
                onClick={onCancel}
                aria-label={`Cancel ${label}`}
                title="Cancel"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
          <div className="upload-progress-track" role="progressbar" aria-label={`Upload progress for ${label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={safeProgress}>
            <span className="upload-progress-fill" style={{ width: `${safeProgress}%` }} />
          </div>
          {phase === 'error' && onRetry && (
            <button type="button" className="upload-progress-retry" onClick={onRetry}>
              Try upload again
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
