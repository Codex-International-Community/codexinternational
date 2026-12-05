import { useState, type FormEvent, type RefObject } from 'react'
import { runAiSlashCommand, type AiSlashCommandResponse } from '../../api/ai'
import { CodeSnippetWorkbench } from './CodeSnippetWorkbench'
import { renderMarkdownWithHighlight } from '../../utils/moatHelpers'
import type { ChannelResolution } from '../../api/moat'
import { saveSticker, type StickerItem } from '../../api/stickers'
import { Icon } from '../common/Icon'
import type { UploadProgressStatus } from '../common/UploadProgress'
import { AiAssistantBar } from './AiAssistantBar'
import { MessageItem } from './MessageItem'
import { Composer } from './Composer'
import type { Attachment, Channel, Message, Server, User } from '../../types/chat'

interface ChatPanelProps {
  currentUserId: string
  currentUserAvatarMediaId?: string
  onOpenProfile: (userId: string) => void
  isDm: boolean
  currentDm?: User
  channel?: Channel
  server?: Server
  feedRef: RefObject<HTMLDivElement | null>
  messageInputRef: RefObject<HTMLTextAreaElement | null>
  messages: Message[]
  pinnedMessageIds: string[]
  composerText: string
  replyTo: Message | null
  editingId: string | null
  attachment: Attachment | null
  attachmentUploadProgress?: number | null
  attachmentUploadPhase?: UploadProgressStatus | null
  attachmentUploadDetail?: string
  attachmentUploadError?: string
  onCancelAttachmentUpload?: () => void
  onComposerTextChange: (value: string) => void
  typingText?: string
  onSendMessage: (e?: FormEvent) => void
  onCancelReply: () => void
  onCancelEdit: () => void
  onAttachmentSelect: (file?: File) => void
  onRemoveAttachment: () => void
  onAddEmoji: (emoji: string) => void
  onSendSticker?: (sticker: StickerItem) => void
  onReact: (messageId: string, emoji: string) => void
  onReply: (message: Message) => void
  onEdit: (message: Message) => void
  onRemove: (message: Message) => void
  onTogglePin: (message: Message) => void
  onOpenPinnedView: () => void
  onInvite: () => void
  onNotify: (text: string) => void
  onDiscoverCommunities: () => void
  onBrowseChannels: () => void
  onBrowsePeople: () => void
  isDev?: boolean
  isOnDutyForServer?: boolean
  onToggleServerOnDuty?: () => void
  onDevDeleteMessage?: (message: Message) => void
  onReportMessage?: (message: Message) => void
  onLoadOlderMessages?: () => void
  loadingOlderMessages?: boolean
  hasMoreOlderMessages?: boolean
  onOpenTopicInThreads?: () => void
  onPromoteChannelToWiki?: () => void
  channelResolution?: ChannelResolution | null
  channelResolutionLoading?: boolean
  canManageResolution?: boolean
  onLinkResolution?: () => void
  onClearResolution?: () => void
}

function localDayKey(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return [date.getFullYear(), date.getMonth(), date.getDate()].join('-')
}

function localDayLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const todayKey = [now.getFullYear(), now.getMonth(), now.getDate()].join('-')
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const yesterdayKey = [yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate()].join('-')
  const key = localDayKey(value)
  if (key === todayKey) return 'Today'
  if (key === yesterdayKey) return 'Yesterday'
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date)
}

export function ChatPanel({
  currentUserId,
  currentUserAvatarMediaId,
  onOpenProfile,
  isDm,
  currentDm,
  channel,
  server,
  feedRef,
  messageInputRef,
  messages,
  pinnedMessageIds,
  composerText,
  replyTo,
  editingId,
  attachment,
  attachmentUploadProgress = null,
  attachmentUploadPhase = null,
  attachmentUploadDetail,
  attachmentUploadError = '',
  onCancelAttachmentUpload,
  onComposerTextChange,
  typingText = '',
  onSendMessage,
  onCancelReply,
  onCancelEdit,
  onAttachmentSelect,
  onRemoveAttachment,
  onAddEmoji,
  onSendSticker,
  onReact,
  onReply,
  onEdit,
  onRemove,
  onTogglePin,
  onOpenPinnedView,
  onInvite,
  onNotify,
  onDiscoverCommunities,
  onBrowseChannels,
  onBrowsePeople,
  isDev = false,
  isOnDutyForServer = false,
  onToggleServerOnDuty,
  onDevDeleteMessage,
  onReportMessage,
  onLoadOlderMessages,
  loadingOlderMessages = false,
  hasMoreOlderMessages = true,
  onOpenTopicInThreads,
  onPromoteChannelToWiki,
  channelResolution,
  channelResolutionLoading = false,
  canManageResolution = false,
  onLinkResolution,
  onClearResolution,
}: ChatPanelProps) {
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null)
  const [snippetWorkbenchOpen, setSnippetWorkbenchOpen] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiResponse, setAiResponse] = useState<AiSlashCommandResponse | null>(null)
  const [aiError, setAiError] = useState('')

  if (!isDm && !server) {
    return (
      <section className="workspace-empty" aria-labelledby="workspace-empty-title">
        <span className="workspace-empty-mark"><Icon name="compass" size={25} /></span>
        <span className="eyebrow">WELCOME TO CODEXTER</span>
        <h1 id="workspace-empty-title">Find your community.</h1>
        <p>Join a community to bring channels, conversations and people into one place.</p>
        <button type="button" className="primary-action" onClick={onDiscoverCommunities}>
          <Icon name="compass" size={16} /> Discover communities
        </button>
        <span className="workspace-empty-note">Join a server to see its channels and start chatting.</span>
      </section>
    )
  }

  if (!isDm && !channel) {
    return (
      <section className="workspace-empty" aria-labelledby="workspace-empty-title">
        <span className="workspace-empty-mark"><Icon name="hash" size={25} /></span>
        <span className="eyebrow">COMMUNITY CHANNELS</span>
        <h1 id="workspace-empty-title">No channels yet.</h1>
        <p>Create or join a server to add channels here.</p>
        <button type="button" className="primary-action" onClick={onBrowseChannels}>Browse channels</button>
      </section>
    )
  }

  if (isDm && !currentDm) {
    return (
      <section className="workspace-empty" aria-labelledby="workspace-empty-title">
        <span className="workspace-empty-mark"><Icon name="users" size={25} /></span>
        <span className="eyebrow">DIRECT MESSAGES</span>
        <h1 id="workspace-empty-title">No conversations yet.</h1>
        <p>Choose a member from the sidebar to start a direct conversation.</p>
        <button type="button" className="primary-action" onClick={onBrowsePeople}>Browse people</button>
      </section>
    )
  }

  const handleStartReply = (message: Message) => {
    onReply(message)
    setActiveMenuId(null)
  }

  const placeholder = isDm
    ? `Message ${currentDm?.name ?? ''}`
    : `Message #${channel?.name ?? ''}`

  const handleComposerSubmit = (event?: FormEvent) => {
    const match = composerText.trim().match(/^\/(ai|ask|summarize|translate|code)(?:\s+([\s\S]*))?$/i)
    if (!match || !channel?.id) {
      onSendMessage(event)
      return
    }
    event?.preventDefault()
    if (aiBusy) return
    const command = match[1].toLowerCase()
    const prompt = (match[2] ?? '').trim()
    setAiBusy(true)
    setAiError('')
    setAiResponse(null)
    void runAiSlashCommand(channel.id, command, prompt, true)
      .then((result) => {
        setAiResponse(result)
        onComposerTextChange('')
      })
      .catch((error: unknown) => {
        setAiError(error instanceof Error ? error.message : 'AI command failed.')
      })
      .finally(() => setAiBusy(false))
  }

  return (
    <>
      {channel?.id && <AiAssistantBar channelId={channel.id} onNotify={onNotify} />}
      <div className="messages-scroll" ref={feedRef} onScroll={(event) => {
        if (event.currentTarget.scrollTop <= 70 && hasMoreOlderMessages && !loadingOlderMessages) onLoadOlderMessages?.()
      }}>
        {loadingOlderMessages && <div className="chat-history-loading" role="status">Loading older messages…</div>}
        <div className="channel-welcome">
          <div className="welcome-icon">
            <Icon name={isDm ? 'message' : 'hash'} size={25} />
          </div>
          <div>
            <span className="eyebrow">{isDm ? 'DIRECT MESSAGE' : 'YOU ARE IN'}</span>
            <h1>{isDm ? currentDm?.name : `#${channel?.name ?? ''}`}</h1>
            <p>
              {isDm
                ? 'This is the beginning of your private conversation.'
                : <>This is the start of <strong>#{channel?.name ?? ''}</strong> in {server?.name}.</>}
            </p>
          </div>
          <div className="welcome-actions">
            <button type="button" onClick={() => isDm ? onNotify('Conversation options opened.') : onInvite()}>
              <Icon name={isDm ? 'more' : 'users'} size={15} />
              {isDm ? 'Options' : 'Invite'}
            </button>
            <button
              type="button"
              onClick={onOpenPinnedView}
              aria-label="Pinned messages"
              title="Pinned messages"
            >
              <Icon name="pin" size={15} />
            </button>
          </div>
        </div>


          {!isDm && channel?.id && (
            <div className="chat-channel-tools">
              <button type="button" onClick={onOpenTopicInThreads} disabled={!onOpenTopicInThreads}>Open in Threads</button>
              <button type="button" onClick={onPromoteChannelToWiki} disabled={!onPromoteChannelToWiki}>Promote to Wiki</button>
              <button type="button" onClick={() => setSnippetWorkbenchOpen(true)}>Code snippets</button>
              {canManageResolution && !channelResolution?.resolution_post_id && (
                <button type="button" onClick={onLinkResolution} disabled={!onLinkResolution}>Link resolution</button>
              )}
            </div>
          )}
          {!isDm && channelResolutionLoading && <div className="channel-resolution-loading">Checking resolution link…</div>}
          {!isDm && channelResolution?.resolution_post_id && (
            <section className="channel-resolution-banner">
              <div>
                <span className="eyebrow">RESOLUTION THREAD</span>
                <strong>{channelResolution.post_author ? 'Solved by ' + channelResolution.post_author : 'Linked solution'}</strong>
                {channelResolution.resolution_note && <p>{channelResolution.resolution_note}</p>}
                {channelResolution.post_content && <p>{channelResolution.post_content}</p>}
              </div>
              <div className="channel-resolution-actions">
                <a href={'/threads/' + encodeURIComponent(channelResolution.resolution_post_id)}>Open Thread</a>
                {canManageResolution && <button type="button" onClick={onClearResolution} disabled={!onClearResolution}>Unlink</button>}
              </div>
            </section>
          )}

        {!isDm && isDev && server && onToggleServerOnDuty && (
          <div className={`dev-onduty-banner ${isOnDutyForServer ? 'active' : ''}`}>
            <span>
              <Icon name="shield" size={14} />{' '}
              {isOnDutyForServer
                ? `On-Duty aktif di ${server.name} (Dev Delete aktif)`
                : `Dev Mode: aktifkan On-Duty untuk moderasi chat di ${server.name}`}
            </span>
            <button type="button" className="dev-chip active" onClick={onToggleServerOnDuty}>
              {isOnDutyForServer ? 'End On-Duty' : 'Start On-Duty'}
            </button>
          </div>
        )}

        {messages.map((message, index) => {
          const dayKey = message.createdAt ? localDayKey(message.createdAt) : ''
          const previousDayKey = index > 0 && messages[index - 1].createdAt
            ? localDayKey(messages[index - 1].createdAt!)
            : ''
          const showDayDivider = Boolean(dayKey && dayKey !== previousDayKey)
          return (
            <div key={message.id} className="message-day-group">
              {showDayDivider && (
                <div className="message-date-divider" role="separator" aria-label={localDayLabel(message.createdAt!)}>
                  <span>{localDayLabel(message.createdAt!)}</span>
                </div>
              )}
              <MessageItem
                message={message}
                currentUserId={currentUserId}
                currentUserAvatarMediaId={currentUserAvatarMediaId}
                onOpenProfile={onOpenProfile}
                isPinned={pinnedMessageIds.includes(message.id)}
                isMenuOpen={activeMenuId === message.id}
                onReact={onReact}
                onReply={handleStartReply}
                onEdit={(item) => { onEdit(item); setActiveMenuId(null) }}
                onRemove={(item) => { onRemove(item); setActiveMenuId(null) }}
                onTogglePin={(item) => { onTogglePin(item); setActiveMenuId(null) }}
                onToggleMenu={(id) => setActiveMenuId((current) => current === id ? null : id)}
                onReplyReferenceClick={(id) => onNotify(`Reply reference: ${id}`)}
                canDevDelete={!isDm && isDev && isOnDutyForServer}
                onDevDelete={onDevDeleteMessage}
                onReportMessage={onReportMessage}
                onSaveSticker={(stickerId) => {
                  void saveSticker(stickerId)
                    .then(() => onNotify('Sticker saved to your collection!'))
                    .catch((err: unknown) =>
                      onNotify(err instanceof Error ? err.message : 'Could not save sticker.'),
                    )
                }}
              />
            </div>
          )
        })}

        {messages.length === 0 && (
          <div className="empty-state">
            <Icon name="message" size={25} />
            <strong>No messages yet</strong>
            <span>Be the first to start the conversation.</span>
          </div>
        )}
      </div>


      {aiBusy && <div className="chat-ai-ephemeral" role="status">Running AI command…</div>}
      {aiError && <div className="chat-ai-ephemeral is-error" role="alert">{aiError}</div>}
      {aiResponse && (
        <section className="chat-ai-ephemeral">
          <div className="chat-ai-ephemeral-head"><strong>{aiResponse.command} · {aiResponse.model}</strong><button type="button" onClick={() => setAiResponse(null)} aria-label="Close AI response">×</button></div>
          <div className="chat-ai-ephemeral-body">{renderMarkdownWithHighlight(aiResponse.answer)}</div>
          <small>{aiResponse.input_tokens.toLocaleString()} input · {aiResponse.output_tokens.toLocaleString()} output tokens · Ephemeral</small>
        </section>
      )}
      {typingText && (
        <div className="typing-indicator" aria-live="polite">{typingText}</div>
      )}

      <Composer
        inputRef={messageInputRef}
        value={composerText}
        placeholder={placeholder}
        replyTo={replyTo}
        editingId={editingId}
        attachment={attachment}
        uploadProgress={attachmentUploadProgress}
        uploadPhase={attachmentUploadPhase}
        uploadDetail={attachmentUploadDetail}
        uploadError={attachmentUploadError}
        onRetryUpload={() => onSendMessage()}
        onCancelUpload={onCancelAttachmentUpload}
        onChange={onComposerTextChange}
        onSubmit={handleComposerSubmit}
        onCancelReply={onCancelReply}
        onCancelEdit={onCancelEdit}
        onAttachmentSelect={onAttachmentSelect}
        onRemoveAttachment={onRemoveAttachment}
        onAddEmoji={onAddEmoji}
        onSendSticker={onSendSticker}
        onNotify={onNotify}
      />
      {snippetWorkbenchOpen && channel?.id && (
        <CodeSnippetWorkbench channelId={channel.id} onClose={() => setSnippetWorkbenchOpen(false)} onNotify={onNotify} />
      )}
    </>
  )
}
