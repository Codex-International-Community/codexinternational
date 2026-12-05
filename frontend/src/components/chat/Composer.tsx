import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react'
import type { StickerItem } from '../../api/stickers'
import { Icon } from '../common/Icon'
import { UploadProgress, type UploadProgressStatus } from '../common/UploadProgress'
import { StickerPicker } from '../common/StickerPicker'
import { handleEnterToSubmit } from '../../utils/composerKey'
import type { Attachment, Message } from '../../types/chat'

interface ComposerProps {
  inputRef: RefObject<HTMLTextAreaElement | null>
  value: string
  placeholder: string
  replyTo: Message | null
  editingId: string | null
  attachment: Attachment | null
  uploadProgress?: number | null
  uploadPhase?: UploadProgressStatus | null
  uploadDetail?: string
  uploadError?: string
  onRetryUpload?: () => void
  onCancelUpload?: () => void
  onChange: (value: string) => void
  onSubmit: (e?: FormEvent) => void
  onCancelReply: () => void
  onCancelEdit: () => void
  onAttachmentSelect: (file?: File) => void
  onRemoveAttachment: () => void
  onAddEmoji: (emoji: string) => void
  onSendSticker?: (sticker: StickerItem) => void
  onNotify?: (message: string) => void
}

export function Composer({
  inputRef,
  value,
  placeholder,
  replyTo,
  editingId,
  attachment,
  uploadProgress = null,
  uploadPhase = null,
  uploadDetail,
  uploadError = '',
  onRetryUpload,
  onCancelUpload,
  onChange,
  onSubmit,
  onCancelReply,
  onCancelEdit,
  onAttachmentSelect,
  onRemoveAttachment,
  onAddEmoji,
  onSendSticker,
  onNotify,
}: ComposerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const [stickerOpen, setStickerOpen] = useState(false)
  const uploadBusy = uploadPhase === 'uploading' || uploadPhase === 'processing'

  const handleFilesChange = (files: FileList | null) => {
    if (!files || files.length === 0) return
    for (const file of Array.from(files)) {
      onAttachmentSelect(file)
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  return (
    <div className="composer-wrap">
      <form className="composer" onSubmit={onSubmit}>
        {replyTo && (
          <div className="replying-to">
            <span>
              Replying to <strong>{replyTo.author}</strong>
            </span>
            <button type="button" onClick={onCancelReply} aria-label="Cancel reply">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}

        {editingId && (
          <div className="replying-to">
            <span>Editing your message</span>
            <button type="button" onClick={onCancelEdit} aria-label="Cancel edit">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}

        {attachment && (
          <div className="attachment-chip">
            <Icon name="paperclip" size={14} />
            {attachment.name}
            <button type="button" onClick={onRemoveAttachment} aria-label="Remove attachment" disabled={uploadBusy}>
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        <div className="composer-main">
          <button
            type="button"
            className="attach"
            aria-label="Attach file"
            title="Attach file"
            disabled={uploadBusy}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="plus" size={20} />
          </button>
          <label htmlFor={inputId} className="visually-hidden">
            Write a message
          </label>
          <textarea
            id={inputId}
            ref={inputRef}
            rows={1}
            className="composer-input"
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) =>
              handleEnterToSubmit(e, Boolean(value.trim() || attachment), () => onSubmit())
            }
          />
          <div className="composer-tools">
            <button
              type="button"
              aria-label="Attach image"
              title="Attach image"
              disabled={uploadBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="image" size={18} />
            </button>
            <button
              type="button"
              aria-label="Sticker or GIF"
              title="Sticker / GIF"
              onClick={() => setStickerOpen((o) => !o)}
            >
              <span style={{ fontSize: '0.72rem', fontWeight: 700 }}>GIF</span>
            </button>
            <button
              type="button"
              aria-label="Add emoji"
              title="Add emoji"
              onClick={() => onAddEmoji('✨')}
            >
              <Icon name="smile" size={18} />
            </button>
            <button
              type="submit"
              className="send"
              aria-label={editingId ? 'Save edit' : 'Send message'}
              title={editingId ? 'Save edit' : 'Send message'}
              disabled={(!value.trim() && !attachment) || uploadBusy}
            >
              <Icon name={editingId ? 'save' : 'send'} size={17} />
            </button>
          </div>
        </div>
      </form>

      {uploadPhase && (
        <UploadProgress
          label={attachment?.name ?? 'Attachment'}
          progress={uploadProgress ?? 0}
          phase={uploadPhase}
          statusDetail={uploadDetail}
          error={uploadError}
          previewUrl={attachment?.url}
          mediaType={attachment?.type}
          onRetry={onRetryUpload}
          onCancel={onCancelUpload}
        />
      )}

      {stickerOpen && (
        <StickerPicker
          onSelect={(sticker) => {
            onSendSticker?.(sticker)
            setStickerOpen(false)
          }}
          onClose={() => setStickerOpen(false)}
          onNotify={onNotify}
        />
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/avif,image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime,application/pdf,text/plain,text/csv,application/zip,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        hidden
        disabled={uploadBusy}
        onChange={(e) => handleFilesChange(e.target.files)}
      />

      <div className="composer-note">
        <span>
          <kbd>ENTER</kbd> to send
        </span>
        <span>Synced with this conversation</span>
      </div>
    </div>
  )
}
