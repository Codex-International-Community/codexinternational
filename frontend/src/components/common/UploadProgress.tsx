export type UploadProgressStatus = 'uploading' | 'processing' | 'complete' | 'error'

interface UploadProgressProps {
  label: string
  progress: number
  phase: UploadProgressStatus
  error?: string
}

export function UploadProgress({ label, progress, phase, error }: UploadProgressProps) {
  const safeProgress = Math.max(0, Math.min(100, Math.round(progress)))
  const statusText = phase === 'uploading'
    ? 'Uploading to the server'
    : phase === 'processing'
      ? 'Finishing upload…'
      : phase === 'complete'
        ? 'Upload complete'
        : 'Upload failed'

  return (
    <div className={`upload-progress upload-progress--${phase}`} role={phase === 'error' ? 'alert' : 'status'} aria-live="polite">
      <div className="upload-progress-heading">
        <span className="upload-progress-indicator" aria-hidden="true">
          {phase === 'complete' ? '✓' : phase === 'error' ? '!' : ''}
        </span>
        <span className="upload-progress-copy">
          <strong title={label}>{label}</strong>
          <small>{error || statusText}</small>
        </span>
        <span className="upload-progress-value" aria-hidden="true">{safeProgress}%</span>
      </div>
      <div className="upload-progress-track" role="progressbar" aria-label={`Upload progress for ${label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={safeProgress}>
        <span className="upload-progress-fill" style={{ width: `${safeProgress}%` }} />
      </div>
    </div>
  )
}
