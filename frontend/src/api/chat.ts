import { apiRequest, apiUpload, getSession, uploadWithProgress, type UploadProgressHandler } from './client'
import { compressMediaInWorker } from '../utils/mediaCompressor'
import { recordUploadTelemetry } from '../utils/devTelemetry'
import type { Message } from '../types/chat'

export interface ChatMessageWire {
  id: string
  channelId: string
  seqId: number
  clientMsgId: string
  authorId?: string
  senderId?: string
  author: string
  initials: string
  tone?: string
  time?: string
  createdAt?: string
  text?: string
  content?: string | null
  reactions?: Record<string, string[]>
  replyTo?: string | null
  replyToId?: string | null
  edited?: boolean
  role?: string
  attachment?: { id: string; name: string; mimeType: string; sizeBytes: number; url: string }
}

export interface MessageAck {
  type: 'MESSAGE_ACK'
  client_msg_id: string
  id: string
  channel_id: string
  seq_id: number
  created_at: string
}

export function mapChatMessage(wire: ChatMessageWire, currentUserId: string): Message {
  const authorId = wire.authorId ?? wire.senderId ?? ''
  const time = wire.createdAt
    ? new Date(wire.createdAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : wire.time ?? ''

  return {
    id: wire.id,
    authorId: authorId === currentUserId ? 'self' : authorId,
    author: wire.author,
    initials: wire.initials,
    tone: authorId === currentUserId ? 'self' : wire.tone ?? 'member',
    time,
    createdAt: wire.createdAt,
    text: wire.text ?? wire.content ?? '',
    reactions: Object.fromEntries(
      Object.entries(wire.reactions ?? {}).map(([emoji, userIds]) => [
        emoji,
        userIds.map((userId) => userId === currentUserId ? 'self' : userId),
      ]),
    ),
    replyTo: wire.replyTo ?? wire.replyToId ?? undefined,
    edited: wire.edited ?? false,
    seqId: wire.seqId,
    clientMsgId: wire.clientMsgId,
    role: wire.role,
    attachment: wire.attachment ? { mediaId: wire.attachment.id, name: wire.attachment.name, type: wire.attachment.mimeType, url: wire.attachment.url } : undefined,
  }
}

export async function listMessages(
  channelId: string,
  afterSeq = 0,
  limit = 100,
  beforeSeq?: number,
): Promise<Message[]> {
  const query = new URLSearchParams({
    limit: String(Math.min(100, Math.max(1, limit))),
  })
  if (beforeSeq !== undefined) {
    query.set('before_seq', String(Math.max(1, beforeSeq)))
  } else {
    query.set('after_seq', String(Math.max(0, afterSeq)))
  }
  const result = await apiRequest<{ messages: ChatMessageWire[] }>(
    `/api/v1/channels/${encodeURIComponent(channelId)}/messages?${query.toString()}`,
  )
  const currentUserId = getSession()?.user.id ?? ''
  return result.messages.map((message) => mapChatMessage(message, currentUserId))
}


export interface ChatMediaUploadResult {
  attachment: {
    id: string
    name: string
    mimeType: string
    sizeBytes: number
    url: string
  }
}

interface PresignMediaResponse {
  mediaId: string
  uploadUrl: string
  method: string
  objectKey: string
  maxBytes: number
}

export async function uploadChatMedia(
  file: File,
  channelId: string,
  durationSecs?: number,
  onProgress?: UploadProgressHandler,
  signal?: AbortSignal,
): Promise<ChatMediaUploadResult> {
  const startedAt = performance.now()
  const user = getSession()?.user
  const tier = user?.can_bypass_compress ? 'pro' : 'standard'
  const prepared = await compressMediaInWorker(file, {
    purpose: 'chat',
    tier,
    signal,
    onProgress: (percent, detail) =>
      onProgress?.({ loaded: percent, total: 100, percent, phase: 'compressing', detail }),
  })
  const uploadFile = prepared.file
  const safeName = uploadFile.name
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120) || 'attachment'

  try {
    const presign = await apiRequest<PresignMediaResponse>('/api/v1/media/presign', {
      method: 'POST',
      body: {
        purpose: 'chat',
        channelId,
        fileName: safeName,
        mimeType: uploadFile.type || 'application/octet-stream',
        sizeBytes: uploadFile.size,
        clientChecked: true,
        clientCompressed: prepared.clientCompressed,
        ...(durationSecs !== undefined ? { durationSecs } : {}),
      },
    })

    await uploadWithProgress<void>(presign.uploadUrl, uploadFile, {
      method: 'PUT',
      headers: { 'Content-Type': uploadFile.type || 'application/octet-stream' },
      onProgress,
      signal,
    })

    const done = await apiRequest<ChatMediaUploadResult>(`/api/v1/media/${presign.mediaId}/complete`, {
      method: 'POST',
      body: { clientCompressed: prepared.clientCompressed },
    })
    recordUploadTelemetry({
      purpose: 'chat',
      fileName: safeName,
      mimeType: uploadFile.type || 'application/octet-stream',
      originalBytes: file.size,
      finalBytes: uploadFile.size,
      compressionPath: prepared.clientCompressed ? 'client-worker' : 'server-lambda',
      uploadRoute: 'r2-presigned',
      fallbackReason: prepared.fallbackReason,
      durationMs: Math.round(performance.now() - startedAt),
    })
    return done
  } catch (error) {
    if (signal?.aborted) throw error
    console.warn('Direct R2 presigned upload fallback to server proxy:', error)
    const done = await apiUpload<ChatMediaUploadResult>('/api/v1/media', uploadFile, safeName, {
      'X-Channel-Id': channelId,
      'X-Media-Checked': '1',
      ...(prepared.clientCompressed ? { 'X-Client-Compressed': '1' } : {}),
    }, onProgress, signal)
    recordUploadTelemetry({
      purpose: 'chat',
      fileName: safeName,
      mimeType: uploadFile.type || 'application/octet-stream',
      originalBytes: file.size,
      finalBytes: uploadFile.size,
      compressionPath: prepared.clientCompressed ? 'client-worker' : 'server-lambda',
      uploadRoute: 'server-proxy',
      fallbackReason: prepared.fallbackReason ?? 'r2-presign-fallback',
      durationMs: Math.round(performance.now() - startedAt),
    })
    return done
  }
}

export async function postMessage(
  channelId: string,
  input: {
    client_msg_id: string
    content: string
    media_id?: string
    reply_to_id?: string
  },
): Promise<MessageAck> {
  const result = await apiRequest<{ ack: MessageAck }>(
    `/api/v1/channels/${encodeURIComponent(channelId)}/messages`,
    { method: 'POST', body: input },
  )
  return result.ack
}

export async function editMessage(messageId: string, content: string): Promise<ChatMessageWire> {
  return apiRequest<ChatMessageWire>(`/api/v1/messages/${encodeURIComponent(messageId)}`, {
    method: 'PATCH',
    body: { content },
  })
}

export async function deleteMessage(messageId: string): Promise<void> {
  await apiRequest<void>(`/api/v1/messages/${encodeURIComponent(messageId)}`, {
    method: 'DELETE',
  })
}

export interface MessageReactionsResult {
  message_id: string
  channel_id: string
  reactions: Record<string, string[]>
}

export async function toggleMessageReaction(
  messageId: string,
  emoji: string,
): Promise<MessageReactionsResult> {
  return apiRequest<MessageReactionsResult>(
    `/api/v1/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}`,
    { method: 'POST' },
  )
}

export async function pinMessage(messageId: string): Promise<void> {
  await apiRequest<void>(`/api/v1/messages/${encodeURIComponent(messageId)}/pin`, { method: 'POST' })
}

export async function unpinMessage(messageId: string): Promise<void> {
  await apiRequest<void>(`/api/v1/messages/${encodeURIComponent(messageId)}/pin`, { method: 'DELETE' })
}

export async function listPinnedMessages(channelId: string): Promise<Message[]> {
  const result = await apiRequest<ChatMessageWire[]>(
    `/api/v1/channels/${encodeURIComponent(channelId)}/pins`,
  )
  const currentUserId = getSession()?.user.id ?? ''
  return result.map((message) => mapChatMessage(message, currentUserId))
}
