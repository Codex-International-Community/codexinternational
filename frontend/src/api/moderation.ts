import { apiRequest } from './client'

export interface CommunityTimeoutResponse {
  community_id: string
  user_id: string
  timed_out_until: string
}

export interface CommunityBanResponse {
  community_id: string
  user_id: string
  expires_at: string | null
}

export interface CommunityBanEntry {
  user_id: string
  username: string
  display_name: string | null
  reason: string
  expires_at: string | null
}

export function listCommunityBans(communityId: string): Promise<CommunityBanEntry[]> {
  return apiRequest<CommunityBanEntry[]>(
    `/api/v1/communities/${encodeURIComponent(communityId)}/bans`,
  )
}

export function timeoutCommunityMember(
  communityId: string,
  userId: string,
  payload: { duration_secs?: number; reason?: string } = {},
): Promise<CommunityTimeoutResponse> {
  return apiRequest<CommunityTimeoutResponse>(
    `/api/v1/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(userId)}/timeout`,
    { method: 'POST', body: payload },
  )
}

export async function clearCommunityMemberTimeout(communityId: string, userId: string): Promise<void> {
  await apiRequest<void>(
    `/api/v1/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(userId)}/timeout`,
    { method: 'DELETE' },
  )
}

export function banCommunityMember(
  communityId: string,
  userId: string,
  payload: { reason?: string; expires_in_secs?: number } = {},
): Promise<CommunityBanResponse> {
  return apiRequest<CommunityBanResponse>(
    `/api/v1/communities/${encodeURIComponent(communityId)}/members/${encodeURIComponent(userId)}/ban`,
    { method: 'POST', body: payload },
  )
}

export async function unbanCommunityMember(communityId: string, userId: string): Promise<void> {
  await apiRequest<void>(
    `/api/v1/communities/${encodeURIComponent(communityId)}/bans/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  )
}
