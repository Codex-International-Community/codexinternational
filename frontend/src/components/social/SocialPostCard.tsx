import { useEffect, useId, useRef, useState, type FormEvent, type TouchEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { uploadSocialMedia } from '../../api/social'
import type { StickerItem } from '../../api/stickers'
import { Icon } from '../common/Icon'
import { UploadProgress, type UploadProgressStatus } from '../common/UploadProgress'
import { Avatar } from '../common/Avatar'
import { StickerPicker } from '../common/StickerPicker'
import { TaggedText } from '../common/TaggedText'
import { TagAutocomplete, type MentionCandidate } from '../common/TagAutocomplete'
import { handleEnterToSubmit } from '../../utils/composerKey'
import type { User } from '../../types/chat'
import type { SocialPost, SocialReply } from '../../types/social'

export interface ReplySubmitPayload {
  text: string
  parentReplyId?: string | null
  mediaUrl?: string
  mediaAlt?: string
  sticker?: StickerItem
}

interface SocialPostCardProps {
  currentUser: User
  currentUsername: string
  onOpenProfile: (userId: string) => void
  post: SocialPost
  isFollowed: boolean
  isReplying: boolean
  replyDraft: string
  onToggleFollow: (handle: string) => void
  onToggleAction: (id: string, action: 'liked' | 'reposted' | 'saved') => void
  onToggleReplyForm: (id: string, parentReply?: { id: string; handle: string } | null) => void
  onReplyDraftChange: (value: string) => void
  onSubmitReply: (e: FormEvent, postId: string, payload: ReplySubmitPayload, reset: () => void) => void
  onEditPost?: (postId: string, content: string) => Promise<void>
  onDeletePost: (postId: string) => void
  onDeleteReply: (postId: string, replyId: string) => void
  onSaveSticker: (stickerId: string) => void
  onShare: (id: string) => void
  onPromoteToWiki?: (postId: string) => void
  onNotify?: (message: string) => void
  replyTarget?: { id: string; handle: string } | null
  mentionCandidates?: MentionCandidate[]
  hashtags?: string[]
  onTagClick?: (tag: string) => void
  isDev?: boolean
  onDevDeletePost?: (postId: string) => void
  onDevDeleteReply?: (postId: string, replyId: string) => void
  onReportPost?: (postId: string) => void
  onReportReply?: (replyId: string) => void
  readOnly?: boolean
  onRequireAuth?: () => void
}

function isVideoMedia(url?: string, alt?: string): boolean {
  const pattern = /\.(mp4|webm|mov|m4v|ogg)(?:$|[?#])/i
  return Boolean((url && pattern.test(url)) || (alt && pattern.test(alt)))
}

export function SocialPostCard({
  currentUser,
  currentUsername,
  onOpenProfile,
  post,
  isReplying,
  replyDraft,
  onToggleAction,
  onToggleReplyForm,
  onReplyDraftChange,
  onSubmitReply,
  onEditPost,
  onDeletePost,
  onDeleteReply,
  onSaveSticker,
  onShare,
  onPromoteToWiki,
  onNotify,
  replyTarget,
  mentionCandidates = [],
  hashtags = [],
  onTagClick,
  isDev = false,
  onDevDeletePost,
  onDevDeleteReply,
  onReportPost,
  onReportReply,
  readOnly = false,
  onRequireAuth,
}: SocialPostCardProps) {
  const replyInputId = useId()
  const replyFileRef = useRef<HTMLInputElement>(null)
  const [replyMediaUrl, setReplyMediaUrl] = useState<string | undefined>()
  const [replyMediaName, setReplyMediaName] = useState<string | undefined>()
  const [replyMediaType, setReplyMediaType] = useState<string | undefined>()
  const [replyPreviewUrl, setReplyPreviewUrl] = useState<string | undefined>()
  const replyPreviewUrlRef = useRef<string | undefined>(undefined)
  const pendingReplyFileRef = useRef<File | null>(null)
  const [replySticker, setReplySticker] = useState<StickerItem | undefined>()
  const [replyPickerOpen, setReplyPickerOpen] = useState(false)
  const [uploadingReplyMedia, setUploadingReplyMedia] = useState(false)
  const [replyUploadProgress, setReplyUploadProgress] = useState(0)
  const [replyUploadPhase, setReplyUploadPhase] = useState<UploadProgressStatus | null>(null)
  const [replyUploadDetail, setReplyUploadDetail] = useState<string | undefined>()
  const replyUploadAbortRef = useRef<AbortController | null>(null)
  const [replyUploadError, setReplyUploadError] = useState('')
  const [replyUploadLabel, setReplyUploadLabel] = useState('Reply media')
  const replyUploadResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [showReplies, setShowReplies] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [editDraft, setEditDraft] = useState(post.text)
  const [savingEdit, setSavingEdit] = useState(false)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const touchStartPoint = useRef<{ x: number; y: number } | null>(null)
  const [replyCursorPos, setReplyCursorPos] = useState<number | null>(null)

  const isOwnPost = post.userId === currentUser.id || post.handle === currentUsername

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault()
    if (!onEditPost || savingEdit) return
    const trimmed = editDraft.trim()
    if (!trimmed && !post.media && !post.sticker) {
      onNotify?.('Teks Threads tidak boleh kosong.')
      return
    }
    if (trimmed === post.text) {
      setIsEditing(false)
      return
    }
    setSavingEdit(true)
    try {
      await onEditPost(post.id, trimmed)
      setIsEditing(false)
    } catch {
      // Error already notified by caller
    } finally {
      setSavingEdit(false)
    }
  }

  const clearLongPress = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current)
    longPressTimer.current = null
  }

  const openPostContextMenu = (x: number, y: number) => {
    setContextMenu({
      x: Math.max(12, Math.min(x, window.innerWidth - 236)),
      y: Math.max(12, Math.min(y, window.innerHeight - 280)),
    })
  }

  const handlePostTouchStart = (event: TouchEvent<HTMLElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('button, a, input, textarea, video, [contenteditable="true"]')) return
    const touch = event.touches[0]
    if (!touch) return
    touchStartPoint.current = { x: touch.clientX, y: touch.clientY }
    clearLongPress()
    longPressTimer.current = setTimeout(() => {
      if (navigator.vibrate) navigator.vibrate(18)
      openPostContextMenu(touch.clientX, touch.clientY)
    }, 3000)
  }

  const handlePostTouchMove = (event: TouchEvent<HTMLElement>) => {
    const touch = event.touches[0]
    const start = touchStartPoint.current
    if (!touch || !start) return
    if (Math.abs(touch.clientX - start.x) > 12 || Math.abs(touch.clientY - start.y) > 12) clearLongPress()
  }

  const handlePostTouchEnd = () => {
    clearLongPress()
    touchStartPoint.current = null
  }

  const handlePostContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    openPostContextMenu(event.clientX, event.clientY)
  }

  const copyPostLink = async () => {
    const url = `${window.location.origin}/threads?post=${encodeURIComponent(post.id)}`
    try {
      await navigator.clipboard?.writeText(url)
      onNotify?.('Link Threads berhasil disalin.')
    } catch {
      onNotify?.('Tidak dapat menyalin link di browser ini.')
    }
    setContextMenu(null)
  }

  const clearReplyPreview = () => {
    if (replyPreviewUrlRef.current) URL.revokeObjectURL(replyPreviewUrlRef.current)
    replyPreviewUrlRef.current = undefined
    setReplyPreviewUrl(undefined)
  }

  const cancelReplyUpload = () => {
    replyUploadAbortRef.current?.abort()
    replyUploadAbortRef.current = null
    setReplyUploadPhase(null)
    setReplyUploadDetail(undefined)
    setReplyUploadProgress(0)
    clearReplyPreview()
    pendingReplyFileRef.current = null
  }

  const uploadReplyFile = async (file: File) => {
    if (replyUploadResetTimerRef.current) window.clearTimeout(replyUploadResetTimerRef.current)
    replyUploadAbortRef.current?.abort()
    const controller = new AbortController()
    replyUploadAbortRef.current = controller
    setUploadingReplyMedia(true)
    setReplyUploadProgress(0)
    setReplyUploadPhase('compressing')
    setReplyUploadDetail(undefined)
    setReplyUploadError('')
    setReplyUploadLabel(file.name)
    try {
      const res = await uploadSocialMedia(file, (update) => {
        if (update.phase === 'compressing') {
          setReplyUploadPhase('compressing')
          setReplyUploadDetail(update.detail)
          setReplyUploadProgress(update.percent)
          return
        }
        setReplyUploadDetail(undefined)
        setReplyUploadProgress(update.percent)
        setReplyUploadPhase(update.percent >= 100 ? 'processing' : 'uploading')
      }, controller.signal)
      setReplyMediaUrl(res.url)
      setReplyMediaName(res.name)
      setReplyMediaType(file.type)
      setReplyUploadProgress(100)
      setReplyUploadPhase('complete')
      setReplyUploadDetail(undefined)
      replyUploadResetTimerRef.current = window.setTimeout(() => {
        setReplyUploadPhase(null)
        clearReplyPreview()
        pendingReplyFileRef.current = null
      }, 1400)
    } catch (error) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : 'Media upload failed.'
      setReplyUploadPhase('error')
      setReplyUploadDetail(undefined)
      setReplyUploadError(message)
      onNotify?.(message)
    } finally {
      if (replyUploadAbortRef.current === controller) replyUploadAbortRef.current = null
      setUploadingReplyMedia(false)
      if (replyFileRef.current) replyFileRef.current.value = ''
    }
  }

  const handleReplyFile = (file?: File) => {
    if (!file || uploadingReplyMedia) return
    clearReplyPreview()
    if (replyUploadResetTimerRef.current) window.clearTimeout(replyUploadResetTimerRef.current)
    const previewUrl = URL.createObjectURL(file)
    replyPreviewUrlRef.current = previewUrl
    setReplyPreviewUrl(previewUrl)
    pendingReplyFileRef.current = file
    setReplyMediaUrl(undefined)
    setReplyMediaName(undefined)
    setReplyMediaType(file.type)
    void uploadReplyFile(file)
  }

  const retryReplyUpload = () => {
    if (!uploadingReplyMedia && pendingReplyFileRef.current) {
      void uploadReplyFile(pendingReplyFileRef.current)
    }
  }

  const resetReplyMedia = () => {
    if (replyUploadResetTimerRef.current) window.clearTimeout(replyUploadResetTimerRef.current)
    clearReplyPreview()
    pendingReplyFileRef.current = null
    setReplyUploadPhase(null)
    setReplyUploadProgress(0)
    setReplyUploadError('')
    setReplyMediaUrl(undefined)
    setReplyMediaName(undefined)
    setReplyMediaType(undefined)
    setReplySticker(undefined)
    setReplyPickerOpen(false)
  }

  useEffect(() => () => {
    if (replyUploadResetTimerRef.current) window.clearTimeout(replyUploadResetTimerRef.current)
    if (replyPreviewUrlRef.current) URL.revokeObjectURL(replyPreviewUrlRef.current)
  }, [])

  const postAvatarUser: User =
    post.userId === currentUser.id || post.handle === currentUsername
      ? currentUser
      : {
          id: post.userId ?? post.handle,
          name: post.author,
          initials: post.initials,
          tone: post.tone,
          avatarMediaId: post.avatarMediaId,
          status: 'online',
        }

  const renderFlatReply = (reply: SocialReply) => {
    const isOwnReply = reply.userId === currentUser.id || reply.handle === currentUsername
    const replyAvatarUser: User = isOwnReply
      ? currentUser
      : {
          id: reply.userId ?? reply.handle,
          name: reply.author,
          initials:
            reply.author
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .map((part) => part[0] ?? '')
              .join('')
              .slice(0, 2)
              .toUpperCase() || 'U',
          tone: 'member',
          avatarMediaId: reply.avatarMediaId,
          status: 'online',
        }
    return (
      <div className="social-reply-node" key={reply.id}>
        <div className="social-reply">
          <div className="social-reply-header">
            <span className="social-reply-avatar">
              {reply.userId ? (
                <button
                  type="button"
                  className="social-profile-avatar-button"
                  onClick={() => onOpenProfile(reply.userId!)}
                  aria-label={`Open ${reply.author}'s profile`}
                >
                  <Avatar user={replyAvatarUser} size="small" />
                </button>
              ) : (
                <Avatar user={replyAvatarUser} size="small" />
              )}
            </span>
            {reply.userId ? (
              <button
                type="button"
                className="social-profile-name-button social-reply-author-trigger"
                onClick={() => onOpenProfile(reply.userId!)}
              >
                {reply.author}
              </button>
            ) : (
              <strong>{reply.author}</strong>
            )}
            {reply.verified && (
              <span className="social-verified" title="Community verified" aria-label="Verified">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
                  <circle cx="12" cy="12" r="10" fill="currentColor" />
                  <path
                    d="M8.5 12.3l2.3 2.3 4.8-5"
                    stroke="#fff"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            )}
            {reply.platformBadge && (
              <span className="platform-tag-pill">{reply.platformBadge}</span>
            )}
            <span>@{reply.handle}</span>
            <time>{reply.time}</time>
          </div>
          {reply.text && (
            <p>
              <TaggedText text={reply.text} onTagClick={onTagClick} />
            </p>
          )}
          {reply.media && (
            isVideoMedia(reply.media, reply.mediaAlt) ? (
              <video
                className="social-reply-media"
                src={reply.media}
                controls
                playsInline
                preload="metadata"
                aria-label={reply.mediaAlt ?? 'Video'}
              />
            ) : (
              <img
                className="social-reply-media"
                src={reply.media}
                alt={reply.mediaAlt ?? ''}
                loading="lazy"
              />
            )
          )}
          {reply.sticker && (
            <div className="social-sticker-wrap">
              <img
                className="social-sticker-img"
                src={reply.sticker.mediaUrl}
                alt={reply.sticker.label || reply.sticker.kind}
                loading="lazy"
              />
              <button
                type="button"
                className="social-save-sticker-btn"
                onClick={() => onSaveSticker(reply.sticker!.id)}
                title="Save sticker to your collection"
              >
                + Save {reply.sticker.kind === 'gif' ? 'GIF' : 'Sticker'}
              </button>
            </div>
          )}
          {!readOnly && (
            <div className="social-reply-actions">
              <button
                type="button"
                onClick={() =>
                  onToggleReplyForm(post.id, { id: reply.id, handle: reply.handle })
                }
              >
                Reply
              </button>
              {isOwnReply && (
                <button
                  type="button"
                  className="social-reply-delete"
                  onClick={() => onDeleteReply(post.id, reply.id)}
                >
                  Delete
                </button>
              )}
              {!isOwnReply && isDev && onDevDeleteReply && (
                <button
                  type="button"
                className="social-reply-delete"
                onClick={() => onDevDeleteReply(post.id, reply.id)}
                title="Dev Delete Reply"
              >
                Dev Delete
              </button>
            )}
            {!isOwnReply && onReportReply && (
              <button
                type="button"
                onClick={() => onReportReply(reply.id)}
                title="Report reply"
              >
                Report
              </button>
            )}
          </div>
          )}
        </div>
      </div>
    )
  }

  const replyTextContent = replyDraft.replace(/^@\S+\s*/, '').trim()
  const canSubmitReply = Boolean(replyTextContent || replyMediaUrl || replySticker)

  return (
    <article
      className={`social-post${contextMenu ? " social-post--context-active" : ""}`}
      id={`post-${post.id}`}
      onTouchStart={handlePostTouchStart}
      onTouchMove={handlePostTouchMove}
      onTouchEnd={handlePostTouchEnd}
      onTouchCancel={handlePostTouchEnd}
      onContextMenu={handlePostContextMenu}
    >
      <div className="social-post-avatar">
        {post.userId ? (
          <button
            type="button"
            className="social-profile-avatar-button"
            onClick={() => onOpenProfile(post.userId!)}
            aria-label={`Open ${post.author}'s profile`}
          >
            <Avatar user={postAvatarUser} />
          </button>
        ) : (
          <Avatar user={postAvatarUser} />
        )}
      </div>

      <div className="social-post-main">
        {post.repostedBy && post.repostedBy.length > 0 && (
          <div className="social-reposted-by">
            <span aria-hidden="true">↻</span>
            <span>
              Reposted by {post.repostedBy.join(', ')}
            </span>
          </div>
        )}
        <div className="social-post-meta">
          <div>
            {post.userId ? (
              <button
                type="button"
                className="social-profile-name-button"
                onClick={() => onOpenProfile(post.userId!)}
              >
                {post.author}
              </button>
            ) : (
              <strong>{post.author}</strong>
            )}
            {post.verified && (
              <span className="social-verified" title="Community verified" aria-label="Verified">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
                  <circle cx="12" cy="12" r="10" fill="currentColor" />
                  <path
                    d="M8.5 12.3l2.3 2.3 4.8-5"
                    stroke="#fff"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            )}
            {post.platformBadge && (
              <span className="platform-tag-pill">{post.platformBadge}</span>
            )}
            <span>@{post.handle}</span>
            <i aria-hidden="true">·</i>
            <time>{post.time}</time>
          </div>
        </div>

        {contextMenu && createPortal(
          <>
            <div className="social-context-backdrop" aria-hidden="true" onClick={() => setContextMenu(null)} />
            <div
              className="social-context-menu"
              role="menu"
              aria-label="Thread actions"
              style={{ left: contextMenu.x, top: contextMenu.y }}
              onClick={(event) => event.stopPropagation()}
            >
              {!readOnly && isOwnPost && (
                <>
                  {onEditPost && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null)
                        setEditDraft(post.text)
                        setIsEditing(true)
                      }}
                    >
                      Edit Threads
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="danger-text"
                    onClick={() => {
                      setContextMenu(null)
                      onDeletePost(post.id)
                    }}
                  >
                    Delete Threads
                  </button>
                </>
              )}
              {!readOnly && !isOwnPost && isDev && onDevDeletePost && (
                <button
                  type="button"
                  role="menuitem"
                  className="danger-text"
                  onClick={() => {
                    setContextMenu(null)
                    onDevDeletePost(post.id)
                  }}
                >
                  Dev Delete Threads
                </button>
              )}
              {!readOnly && !isOwnPost && onReportPost && (
                <button
                  type="button"
                  role="menuitem"
                  className="danger-text"
                  onClick={() => {
                    setContextMenu(null)
                    onReportPost(post.id)
                  }}
                >
                  Report Threads
                </button>
              )}
              {!readOnly && onPromoteToWiki && (
                <button type="button" role="menuitem" onClick={() => { setContextMenu(null); onPromoteToWiki(post.id) }}>Promote to Wiki</button>
              )}
              <button type="button" role="menuitem" onClick={() => void copyPostLink()}>Copy link</button>
              {post.text && (
                <button type="button" role="menuitem" onClick={() => {
                  void navigator.clipboard?.writeText(post.text ?? '')
                  setContextMenu(null)
                  onNotify?.('Teks Threads berhasil disalin.')
                }}>Copy text</button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null)
                  if (readOnly) {
                    onRequireAuth?.()
                    return
                  }
                  setShowReplies(true)
                  onToggleReplyForm(post.id)
                }}
              >
                Reply / Comment
              </button>
            </div>
          </>,
          document.body
        )}

        {isEditing ? (
          <form className="social-reply-form" onSubmit={(e) => void handleSaveEdit(e)}>
            <textarea
              rows={3}
              maxLength={500}
              autoFocus
              value={editDraft}
              disabled={savingEdit}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setIsEditing(false)
                  return
                }
                handleEnterToSubmit(
                  e,
                  Boolean(editDraft.trim() || post.media || post.sticker),
                  () => e.currentTarget.form?.requestSubmit(),
                )
              }}
              placeholder="Edit Threads..."
            />
            <button type="button" disabled={savingEdit} onClick={() => setIsEditing(false)}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit || (!editDraft.trim() && !post.media && !post.sticker)}
            >
              {savingEdit ? 'Saving...' : 'Save'}
            </button>
          </form>
        ) : post.text ? (
          <p className="social-post-copy">
            <TaggedText text={post.text} onTagClick={onTagClick} />
          </p>
        ) : null}

        {post.media && (
          isVideoMedia(post.media, post.mediaAlt) ? (
            <video
              className="social-post-media"
              src={post.media}
              controls
              playsInline
              preload="metadata"
              aria-label={post.mediaAlt ?? 'Video'}
            />
          ) : (
            <img
              className="social-post-media"
              src={post.media}
              alt={post.mediaAlt ?? ''}
              loading="lazy"
            />
          )
        )}

        {post.sticker && (
          <div className="social-sticker-wrap">
            <img
              className="social-sticker-img"
              src={post.sticker.mediaUrl}
              alt={post.sticker.label || post.sticker.kind}
              loading="lazy"
            />
            <button
              type="button"
              className="social-save-sticker-btn"
              onClick={() => onSaveSticker(post.sticker!.id)}
              title="Save sticker to your collection"
            >
              + Save {post.sticker.kind === 'gif' ? 'GIF' : 'Sticker'}
            </button>
          </div>
        )}

        <div className="social-post-actions">
          <button
            type="button"
            aria-label={`Reply (${post.replies.length})`}
            aria-expanded={readOnly ? showReplies : isReplying}
            className={(readOnly ? showReplies : isReplying) ? 'active' : ''}
            onClick={() => {
              setShowReplies((v) => !v)
              if (!readOnly) {
                onToggleReplyForm(post.id, null)
              }
            }}
            title={readOnly ? 'View replies' : 'Reply'}
          >
            <Icon name="message" size={17} />
            <span>{post.replies.length}</span>
          </button>

          <button
            type="button"
            aria-label={`Repost (${post.reposts})`}
            aria-pressed={post.reposted}
            className={post.reposted ? 'is-reposted' : ''}
            onClick={() => (readOnly ? onRequireAuth?.() : onToggleAction(post.id, 'reposted'))}
            title={readOnly ? 'Sign in to repost' : 'Repost'}
          >
            <span className="social-repost-mark" aria-hidden="true">↻</span>
            <span>{post.reposts.toLocaleString()}</span>
          </button>

          <button
            type="button"
            aria-label={`Like (${post.likes})`}
            aria-pressed={post.liked}
            className={post.liked ? 'is-liked' : ''}
            onClick={() => (readOnly ? onRequireAuth?.() : onToggleAction(post.id, 'liked'))}
            title={readOnly ? 'Sign in to like' : 'Like'}
          >
            {post.liked ? (
              <svg
                className="social-heart-filled"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="#ef4444"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
            ) : (
              <Icon name="heart" size={17} />
            )}
            <span>{post.likes.toLocaleString()}</span>
          </button>

          <button
            type="button"
            aria-label="Share post"
            onClick={() => onShare(post.id)}
            title="Share"
          >
            <Icon name="share" size={16} />
            <span>Share</span>
          </button>

          {!readOnly && (
          <button
            type="button"
            aria-label={post.saved ? 'Remove bookmark' : 'Save post'}
            aria-pressed={post.saved}
            className={`social-save ${post.saved ? 'is-saved' : ''}`}
            onClick={() => onToggleAction(post.id, 'saved')}
            title={post.saved ? 'Remove bookmark' : 'Save post'}
          >
            {post.saved ? (
              <svg
                className="social-bookmark-filled"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="#facc15"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M6 3h12v18l-6-4-6 4V3Z" />
              </svg>
            ) : (
              <Icon name="bookmark" size={16} />
            )}
          </button>
          )}
        </div>

        {showReplies && post.replies.length > 0 && (
          <div className="social-replies">
            <span className="social-reply-stem" />
            <div className="social-reply-tree">
              {post.replies.map((r) => renderFlatReply(r))}
            </div>
          </div>
        )}

        {!readOnly && isReplying && (
          <div className="social-reply-composer-wrap">
            <form
              className="social-reply-form"
              onSubmit={(e) =>
                onSubmitReply(
                  e,
                  post.id,
                  {
                    text: replyDraft.trim(),
                    parentReplyId: replyTarget?.id ?? null,
                    mediaUrl: replyMediaUrl,
                    mediaAlt: replyMediaName,
                    sticker: replySticker,
                  },
                  resetReplyMedia,
                )
              }
            >
              <Avatar user={currentUser} size="small" />
              <label htmlFor={replyInputId} className="visually-hidden">
                Reply to @{replyTarget ? replyTarget.handle : post.handle}
              </label>
              <textarea
                id={replyInputId}
                rows={1}
                autoFocus
                value={replyDraft}
                onChange={(e) => {
                  setReplyCursorPos(e.target.selectionStart)
                  onReplyDraftChange(e.target.value)
                }}
                onClick={(e) => setReplyCursorPos(e.currentTarget.selectionStart)}
                onKeyUp={(e) => setReplyCursorPos(e.currentTarget.selectionStart)}
                onKeyDown={(e) =>
                  handleEnterToSubmit(
                    e,
                    Boolean(replyTextContent || replyMediaUrl || replySticker),
                    () => e.currentTarget.form?.requestSubmit(),
                  )
                }
                placeholder={`Reply to @${replyTarget ? replyTarget.handle : post.handle}`}
              />
              <input
                ref={replyFileRef}
                type="file"
                hidden
                accept="image/*,video/*"
                onChange={(e) => void handleReplyFile(e.target.files?.[0])}
              />
              <button
                type="button"
                className="social-reply-tool-btn"
                disabled={uploadingReplyMedia}
                onClick={() => replyFileRef.current?.click()}
                title="Attach media"
              >
                <Icon name="paperclip" size={14} />
              </button>
              <button
                type="button"
                className="social-reply-tool-btn"
                onClick={() => setReplyPickerOpen((o) => !o)}
                title="Sticker / GIF"
              >
                GIF
              </button>
              <button type="submit" disabled={!canSubmitReply || uploadingReplyMedia}>
                Reply
              </button>
            </form>

            {replyUploadPhase && (
              <UploadProgress
                label={replyUploadLabel}
                progress={replyUploadProgress}
                phase={replyUploadPhase}
                statusDetail={replyUploadDetail}
                error={replyUploadError}
                previewUrl={replyPreviewUrl}
                mediaType={replyMediaType}
                onRetry={retryReplyUpload}
                onCancel={cancelReplyUpload}
              />
            )}

            {replyMediaUrl && !replyUploadPhase && (
              <div className="social-compose-preview">
                {replyMediaType?.startsWith('video/') ? (
                  <video src={replyMediaUrl} muted controls playsInline preload="metadata" />
                ) : (
                  <img src={replyMediaUrl} alt={replyMediaName ?? 'Reply attachment'} />
                )}
                <button
                  type="button"
                  className="social-preview-remove"
                  onClick={() => {
                    setReplyMediaUrl(undefined)
                    setReplyMediaName(undefined)
                  }}
                >
                  ✕
                </button>
              </div>
            )}

            {replySticker && (
              <div className="social-compose-preview social-compose-preview--sticker">
                <img src={replySticker.media_url} alt={replySticker.label || replySticker.kind} />
                <button
                  type="button"
                  className="social-preview-remove"
                  onClick={() => setReplySticker(undefined)}
                >
                  ✕
                </button>
              </div>
            )}

            {replyPickerOpen && (
              <StickerPicker
                onSelect={(sticker) => {
                  setReplySticker(sticker)
                  setReplyPickerOpen(false)
                }}
                onClose={() => setReplyPickerOpen(false)}
                onNotify={onNotify}
              />
            )}

            <TagAutocomplete
              value={replyDraft}
              cursorPos={replyCursorPos}
              localUsers={mentionCandidates}
              hashtags={hashtags}
              onApply={(next) => {
                onReplyDraftChange(next)
                setReplyCursorPos(next.length)
              }}
            />
          </div>
        )}
      </div>
    </article>
  )
}
