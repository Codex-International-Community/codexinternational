import { apiRequest, publicApiUrl } from './client'

export interface WikiArticle {
  id: string
  slug: string
  title: string
  question_summary: string
  solution_markdown: string
  tags: string[]
  source_type: string
  source_id: string
  is_public: boolean
  view_count: number
  created_at: string
  updated_at: string
}

export interface BuilderSkill {
  tag: string
  score: number
}

export interface BuilderProfile {
  user_id: string
  uid: string
  username: string
  display_name: string
  bio: string
  platform_role: string
  platform_badge: string | null
  is_verified: boolean
  global_xp: number
  global_level: number
  approved_contributions: number
  solved_wiki_count: number
  posts_count: number
  skills: BuilderSkill[]
  joined_at: string
}

export interface CodeSnippet {
  id: string
  author_id: string | null
  channel_id: string | null
  message_id: string | null
  post_id: string | null
  language: string
  title: string
  code: string
  diff_patch: string
  is_public: boolean
  created_at: string
}

export interface UserSkillTag {
  tag: string
  score: number
  opt_in: boolean
  updated_at: string
}

export interface RadarQuestion {
  id: string
  community_id: string | null
  channel_id: string | null
  author_id: string
  title: string
  body: string
  tags: string[]
  status: string
  matched_user_ids: string[]
  solved_wiki_id: string | null
  created_at: string
  solved_at: string | null
}

export interface ChannelResolution {
  channel_id: string
  resolution_post_id: string | null
  resolution_note: string | null
  post_content: string | null
  post_author: string | null
}

export function listPublicWiki(filters: { q?: string; tag?: string } = {}): Promise<WikiArticle[]> {
  const query = new URLSearchParams()
  if (filters.q?.trim()) query.set('q', filters.q.trim())
  if (filters.tag?.trim()) query.set('tag', filters.tag.trim())
  const serialized = query.toString()
  const suffix = serialized ? `?${serialized}` : ''
  return apiRequest<WikiArticle[]>(`/api/v1/moat/wiki${suffix}`, { auth: false })
}

export function getWikiArticle(slug: string): Promise<WikiArticle> {
  return apiRequest<WikiArticle>(`/api/v1/moat/wiki/${encodeURIComponent(slug)}`, { auth: false })
}

export function getBuilderProfile(username: string): Promise<BuilderProfile> {
  return apiRequest<BuilderProfile>(
    `/api/v1/moat/builders/${encodeURIComponent(username)}`,
    { auth: false },
  )
}

export function builderBadgeUrl(username: string): string {
  return publicApiUrl(`/api/v1/moat/builders/${encodeURIComponent(username)}/badge.svg`)
}

export function builderBadgeMarkdown(username: string): string {
  return `![Codex Builder](${builderBadgeUrl(username)})`
}

export function promoteChannelToWiki(
  channelId: string,
  payload: { title: string; tags?: string[]; is_public?: boolean; from_seq?: number },
): Promise<WikiArticle> {
  return apiRequest<WikiArticle>(`/api/v1/moat/wiki/from-channel/${encodeURIComponent(channelId)}`, {
    method: 'POST',
    body: payload,
  })
}

export function promotePostToWiki(
  postId: string,
  payload: { title?: string; tags?: string[]; is_public?: boolean },
): Promise<WikiArticle> {
  return apiRequest<WikiArticle>(`/api/v1/moat/wiki/from-post/${encodeURIComponent(postId)}`, {
    method: 'POST',
    body: payload,
  })
}

export function createCodeSnippet(payload: {
  channel_id?: string
  message_id?: string
  post_id?: string
  language: string
  title?: string
  code?: string
  diff_patch?: string
  is_public?: boolean
}): Promise<CodeSnippet> {
  return apiRequest<CodeSnippet>('/api/v1/moat/snippets', { method: 'POST', body: payload })
}

export function getCodeSnippet(id: string): Promise<CodeSnippet> {
  return apiRequest<CodeSnippet>(`/api/v1/moat/snippets/${encodeURIComponent(id)}`)
}

export function explainCodeSnippet(id: string): Promise<{ snippet_id: string; explanation: string; model: string }> {
  return apiRequest<{ snippet_id: string; explanation: string; model: string }>(
    `/api/v1/moat/snippets/${encodeURIComponent(id)}/ai-explain`,
    { method: 'POST' },
  )
}

export function getMySkills(): Promise<UserSkillTag[]> {
  return apiRequest<UserSkillTag[]>('/api/v1/moat/skills/me')
}

export function updateMySkills(payload: { tags: string[]; opt_in: boolean }): Promise<UserSkillTag[]> {
  return apiRequest<UserSkillTag[]>('/api/v1/moat/skills/me', { method: 'PUT', body: payload })
}

export function listRadarQuestions(filters: { status?: 'OPEN' | 'SOLVED'; tag?: string } = {}): Promise<RadarQuestion[]> {
  const query = new URLSearchParams()
  if (filters.status) query.set('status', filters.status)
  if (filters.tag?.trim()) query.set('tag', filters.tag.trim())
  const serialized = query.toString()
  const suffix = serialized ? `?${serialized}` : ''
  return apiRequest<RadarQuestion[]>(`/api/v1/moat/radar/questions${suffix}`, { auth: true })
}

export function createRadarQuestion(payload: {
  community_id?: string
  channel_id?: string
  title: string
  body: string
  tags: string[]
}): Promise<RadarQuestion> {
  return apiRequest<RadarQuestion>('/api/v1/moat/radar/questions', { method: 'POST', body: payload })
}

export function solveRadarQuestion(id: string, payload: { solver_user_id?: string; wiki_id?: string } = {}): Promise<RadarQuestion> {
  return apiRequest<RadarQuestion>(
    `/api/v1/moat/radar/questions/${encodeURIComponent(id)}/solve`,
    { method: 'POST', body: payload },
  )
}

export function openThreadFromChannel(
  channelId: string,
  payload: { title?: string; content?: string; from_seq?: number } = {},
): Promise<{ post_id: string; source_channel_id: string; content: string; created_at: string }> {
  return apiRequest<{ post_id: string; source_channel_id: string; content: string; created_at: string }>(
    `/api/v1/moat/channels/${encodeURIComponent(channelId)}/open-thread`,
    { method: 'POST', body: payload },
  )
}

export function getChannelResolution(channelId: string): Promise<ChannelResolution> {
  return apiRequest<ChannelResolution>(
    `/api/v1/moat/channels/${encodeURIComponent(channelId)}/resolution`,
  )
}

export function setChannelResolution(
  channelId: string,
  payload: { post_id: string; note?: string },
): Promise<ChannelResolution> {
  return apiRequest<ChannelResolution>(
    `/api/v1/moat/channels/${encodeURIComponent(channelId)}/resolution`,
    { method: 'PUT', body: payload },
  )
}

export function clearChannelResolution(channelId: string): Promise<void> {
  return apiRequest<void>(
    `/api/v1/moat/channels/${encodeURIComponent(channelId)}/resolution`,
    { method: 'DELETE' },
  )
}
