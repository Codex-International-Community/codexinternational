import { useEffect, useId, useRef, useState } from 'react'
import { uploadProfileAvatar, updateProfileAvatar } from '../../api/auth'
import { ApiError, publicApiUrl } from '../../api/client'
import { Icon } from './Icon'
import type { User } from '../../types/chat'
import {
  banCommunityMember,
  clearCommunityMemberTimeout,
  listCommunityBans,
  timeoutCommunityMember,
  unbanCommunityMember,
  type CommunityBanEntry,
} from '../../api/moderation'

interface MemberProfileProps {
  user: User
  serverName?: string
  isSelf: boolean
  onClose: () => void
  onMessage: () => void
  onCopyId: () => void
  onEditProfile?: () => void
  communityId?: string
  canModerate?: boolean
  onNotify?: (message: string) => void
}

function formatProfileDate(value?: string): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date)
}

export function MemberProfile({
  user,
  serverName,
  isSelf,
  onClose,
  onMessage,
  onCopyId,
  onEditProfile,
  communityId,
  canModerate = false,
  onNotify,
}: MemberProfileProps) {
  const avatarInputId = useId()
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarError, setAvatarError] = useState('')
  const [avatarInfo, setAvatarInfo] = useState('')
  const [moderationReason, setModerationReason] = useState('')
  const [moderationBusy, setModerationBusy] = useState(false)
  const [moderationError, setModerationError] = useState('')
  const [bans, setBans] = useState<CommunityBanEntry[] | null>(null)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const roleName = user.isOwner ? 'Server Owner' : user.role ?? 'Member'
  const roleStyle = user.roleColor
    ? {
        color: user.roleColor,
        borderColor: `${user.roleColor}66`,
        backgroundColor: `${user.roleColor}18`,
      }
    : undefined
  const accountCreated = formatProfileDate(user.accountCreatedAt)
  const serverJoined = formatProfileDate(user.serverJoinedAt)


  const runModerationAction = async (action: () => Promise<void>, fallbackError: string) => {
    if (!communityId || moderationBusy) return
    setModerationBusy(true)
    setModerationError('')
    try {
      await action()
    } catch (error) {
      setModerationError(error instanceof Error ? error.message : fallbackError)
    } finally {
      setModerationBusy(false)
    }
  }

  const handleTimeout = (durationSecs: number) =>
    runModerationAction(async () => {
      await timeoutCommunityMember(communityId!, user.id, {
        duration_secs: durationSecs,
        reason: moderationReason.trim(),
      })
      onNotify?.('Member timeout applied.')
    }, 'Could not timeout this member.')

  const handleClearTimeout = () =>
    runModerationAction(async () => {
      await clearCommunityMemberTimeout(communityId!, user.id)
      onNotify?.('Member timeout cleared.')
    }, 'Could not clear this timeout.')

  const handleBan = () => {
    if (!window.confirm(`Ban @${user.username || user.name} from ${serverName ?? 'this community'}?`)) return
    void runModerationAction(async () => {
      await banCommunityMember(communityId!, user.id, { reason: moderationReason.trim() })
      onNotify?.('Member banned from this community.')
      onClose()
    }, 'Could not ban this member.')
  }

  const handleLoadBans = () =>
    runModerationAction(async () => {
      setBans(await listCommunityBans(communityId!))
    }, 'Could not load community bans.')

  const handleUnban = (targetUserId: string) =>
    runModerationAction(async () => {
      await unbanCommunityMember(communityId!, targetUserId)
      setBans((current) => current ? current.filter((item) => item.user_id !== targetUserId) : current)
      onNotify?.('Member unbanned.')
    }, 'Could not unban this member.')

  const handleAvatarUpload = async (file?: File) => {
    if (!file || avatarBusy) return
    setAvatarError('')
    setAvatarInfo('')
    setAvatarBusy(true)
    try {
      await uploadProfileAvatar(file)
      setAvatarInfo('Profile photo updated.')
    } catch (error) {
      setAvatarError(
        error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Failed to upload profile photo.',
      )
    } finally {
      setAvatarBusy(false)
    }
  }

  const handleAvatarRemove = async () => {
    if (!user.avatarMediaId || avatarBusy) return
    setAvatarError('')
    setAvatarInfo('')
    setAvatarBusy(true)
    try {
      await updateProfileAvatar(null)
      setAvatarInfo('Profile photo removed.')
    } catch (error) {
      setAvatarError(error instanceof ApiError ? error.message : 'Failed to remove profile photo.')
    } finally {
      setAvatarBusy(false)
    }
  }

  return (
    <div className="member-profile-overlay" onClick={onClose}>
      <section
        className="member-profile-card"
        role="dialog"
        aria-modal="true"
        aria-label={`${user.name} profile`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="member-profile-cover">
          <button type="button" className="member-profile-close" onClick={onClose} aria-label="Close profile">
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="member-profile-identity">
          <div className={`member-profile-avatar avatar ${user.tone}`} aria-hidden="true">
            {user.avatarMediaId ? (
              <img className="avatar-photo" src={publicApiUrl(`/api/v1/media/avatar/${encodeURIComponent(user.avatarMediaId)}`)} alt="" draggable={false} />
            ) : user.initials}
            <i className={`status ${user.status}`} />
          </div>
          <div className="member-profile-identity-copy">
            <div className="member-profile-name-line">
              <h2>{user.name}</h2>
              {isSelf && <span className="member-profile-you">YOU</span>}
            </div>
            <p>@{user.username || user.id.slice(0, 8)}</p>
              <span className={`member-profile-presence member-profile-presence--${user.status}`}>
              <i />
              {user.status === 'online'
                ? 'Online'
                : user.status === 'dnd'
                  ? 'Do Not Disturb'
                  : user.status === 'invisible'
                    ? 'Invisible'
                    : 'Away'}
            </span>
          </div>
        </div>

        <div className="member-profile-content">
          <div className="member-profile-role-row">
            <span className="member-profile-section-label">{serverName ? 'SERVER ROLE' : 'COMMUNITY ROLE'}</span>
            <span className="member-profile-role" style={roleStyle}>
              {roleName}
            </span>
          </div>

          <section className="member-profile-section">
            <h3>About me</h3>
            <p className={user.bio?.trim() ? '' : 'member-profile-muted'}>
              {user.bio?.trim() || 'This member has not added an introduction yet.'}
            </p>
          </section>

          <section className="member-profile-section">
            <h3>{serverName ? 'Server activity' : 'Profile details'}</h3>
            {serverName && <div className="member-profile-server-name">{serverName}</div>}
            <div className="member-profile-facts">
              {serverJoined && (
                <div>
                  <span>Joined this server</span>
                  <strong>{serverJoined}</strong>
                </div>
              )}
              {accountCreated && (
                <div>
                  <span>Joined Codexter</span>
                  <strong>{accountCreated}</strong>
                </div>
              )}
              <div>
                <span>Level</span>
                <strong>{user.globalLevel ?? 1}</strong>
              </div>
              <div>
                <span>Total XP</span>
                <strong>{(user.globalXp ?? 0).toLocaleString()}</strong>
              </div>
            </div>
          </section>


          {canModerate && communityId && !isSelf && (
            <section className="member-profile-section member-profile-moderation">
              <h3>Community moderation</h3>
              <label>
                <span>Reason (optional)</span>
                <textarea value={moderationReason} onChange={(event) => setModerationReason(event.target.value)} maxLength={500} rows={2} placeholder="Add a moderation reason…" />
              </label>
              <div className="member-profile-moderation-actions">
                <button type="button" onClick={() => void handleTimeout(600)} disabled={moderationBusy}>Timeout 10 min</button>
                <button type="button" onClick={() => void handleTimeout(3600)} disabled={moderationBusy}>Timeout 1 hour</button>
                <button type="button" onClick={() => void handleTimeout(86400)} disabled={moderationBusy}>Timeout 1 day</button>
                <button type="button" className="member-profile-remove" onClick={() => void handleClearTimeout()} disabled={moderationBusy}>Clear timeout</button>
                <button type="button" className="member-profile-remove" onClick={() => void handleBan()} disabled={moderationBusy}>Ban member</button>
                <button type="button" onClick={() => void handleLoadBans()} disabled={moderationBusy}>Ban list</button>
              </div>
              {bans && (
                <div className="member-profile-bans">
                  {bans.length === 0 ? (
                    <span className="member-profile-muted">No active bans in this community.</span>
                  ) : bans.map((entry) => (
                    <div key={entry.user_id} className="member-profile-ban-row">
                      <span>@{entry.username}{entry.reason ? ` · ${entry.reason}` : ''}</span>
                      <button type="button" onClick={() => void handleUnban(entry.user_id)} disabled={moderationBusy}>Unban</button>
                    </div>
                  ))}
                </div>
              )}
              {moderationError && <p className="member-profile-avatar-feedback is-error" role="alert">{moderationError}</p>}
            </section>
          )}

          <div className="member-profile-actions">
            {!isSelf && (
              <button type="button" className="member-profile-message" onClick={onMessage}>
                <Icon name="message" size={15} />
                Message
              </button>
            )}
            {isSelf && (
              <>
                {isSelf && onEditProfile && (
                  <button
                    type="button"
                    className="member-profile-primary"
                    onClick={() => {
                      onClose()
                      onEditProfile()
                    }}
                  >
                    <Icon name="edit" size={15} />
                    Edit profile
                  </button>
                )}
                <button
                  type="button"
                  className="member-profile-avatar-upload"
                  disabled={avatarBusy}
                  onClick={() => avatarInputRef.current?.click()}
                  title="Upload a new profile photo. GIF is supported."
                >
                  <Icon name="image" size={15} />
                  {avatarBusy ? 'Uploading…' : 'Change photo'}
                </button>
                {user.avatarMediaId && (
                  <button
                    type="button"
                    className="member-profile-remove"
                    onClick={() => void handleAvatarRemove()}
                    disabled={avatarBusy}
                  >
                    Remove photo
                  </button>
                )}
                <input
                  ref={avatarInputRef}
                  id={avatarInputId}
                  type="file"
                  accept="image/avif,image/jpeg,image/png,image/webp,image/gif"
                  disabled={avatarBusy}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    void handleAvatarUpload(file)
                  }}
                  className="member-profile-avatar-input"
                />
              </>
            )}
            <button type="button" className="member-profile-copy" onClick={onCopyId}>
              <Icon name="copy" size={15} />
              Copy user ID
            </button>
          </div>
          {isSelf && avatarError && <p className="member-profile-avatar-feedback is-error" role="alert">{avatarError}</p>}
          {isSelf && avatarInfo && <p className="member-profile-avatar-feedback is-success" role="status">{avatarInfo}</p>}
        </div>
      </section>
    </div>
  )
}
