import { useEffect, useRef, useState } from 'react'
import { Icon } from '../common/Icon'
import type { Channel } from '../../types/chat'
import type { IconName, View } from '../../types/common'
import type { SocialTab } from '../../types/social'

interface TopbarProps {
  view: View
  title: string
  channel?: Channel
  isMobile?: boolean
  membersOpen: boolean
  searchOpen: boolean
  notificationRead: boolean
  unreadCount: number
  onBack?: () => void
  onNavigateHome?: () => void
  onNavigateSocial?: () => void
  onNavigateDiscover?: () => void
  socialTab?: SocialTab
  onSocialTabChange?: (tab: SocialTab) => void
  onFocusSocialComposer: () => void
  onVoiceCallModal: () => void
  onVideoCallModal: () => void
  onOpenPinned: () => void
  onToggleMembers: () => void
  onToggleSearch: () => void
  onOpenNotifications: () => void
  onOpenInbox: () => void
  onOpenSettings?: () => void
  onCopyLink: () => void
}

export function Topbar({
  view,
  title,
  channel,
  isMobile = false,
  membersOpen,
  searchOpen,
  notificationRead,
  unreadCount,
  onBack,
  onNavigateHome,
  onNavigateSocial,
  onNavigateDiscover,
  socialTab = 'for-you',
  onSocialTabChange,
  onVoiceCallModal,
  onVideoCallModal,
  onOpenPinned,
  onToggleMembers,
  onToggleSearch,
  onOpenNotifications,
  onOpenInbox,
  onOpenSettings,
  onCopyLink,
}: TopbarProps) {
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const modeMenuRef = useRef<HTMLDivElement>(null)
  const canSwitchMode =
    !isMobile &&
    (view === 'home' || view === 'social' || view === 'discover') &&
    Boolean(onNavigateHome && onNavigateSocial && onNavigateDiscover)

  useEffect(() => {
    setModeMenuOpen(false)
  }, [view])

  useEffect(() => {
    if (!modeMenuOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(event.target as Node)) {
        setModeMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setModeMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [modeMenuOpen])

  const symbolIcon: IconName =
    view === 'social'
      ? 'thread'
      : view === 'channels'
        ? 'hash'
        : view === 'people'
          ? 'users'
          : view === 'bots'
            ? 'shield'
            : view === 'home'
              ? 'users'
              : view === 'dm'
                ? 'message'
                : view === 'discover'
                  ? 'compass'
                  : view === 'settings'
                    ? 'settings'
                    : view === 'notifications'
                      ? 'bell'
                      : view === 'pinned'
                        ? 'pin'
                        : view === 'not-found'
                          ? 'help'
                          : channel?.type === 'voice'
                            ? 'volume'
                            : 'hash'

  const topicText =
    view === 'home'
      ? ''
      : view === 'channel'
        ? 'A place to share ideas and catch up.'
        : view === 'dm'
          ? 'Your private conversation.'
          : view === 'social'
            ? 'Public thoughts and conversations from your people.'
            : view === 'bots'
              ? 'Create bots and issue one-time VPS tokens.'
              : 'Your space, your way.'

  return (
    <header className={`topbar ${isMobile ? 'topbar--mobile' : 'topbar--desktop'}`}>
      <div className="topbar-title">
        {view === 'discover' && onBack && (
          <button type="button" className="discover-back" onClick={onBack} aria-label="Back to previous page" title="Back">
            <Icon name="arrowLeft" size={18} />
          </button>
        )}
        {canSwitchMode ? (
          <div className="topbar-mode-wrap" ref={modeMenuRef}>
            <button
              type="button"
              className="topbar-mode-trigger"
              aria-expanded={modeMenuOpen}
              aria-haspopup="menu"
              onClick={() => setModeMenuOpen((open) => !open)}
              title="Switch mode"
            >
              <span className="channel-symbol">
                <Icon name={symbolIcon} />
              </span>
              <strong>{title}</strong>
              <Icon name="chevron" size={14} />
            </button>
            {modeMenuOpen && (
              <div className="topbar-mode-menu" role="menu" aria-label="Switch workspace mode">
                <button
                  type="button"
                  role="menuitem"
                  className={view === 'home' ? 'active' : ''}
                  onClick={() => {
                    setModeMenuOpen(false)
                    onNavigateHome?.()
                  }}
                >
                  <Icon name="users" size={16} />
                  <span>Friends</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={view === 'social' ? 'active' : ''}
                  onClick={() => {
                    setModeMenuOpen(false)
                    onNavigateSocial?.()
                  }}
                >
                  <Icon name="thread" size={16} />
                  <span>Threads</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={view === 'discover' ? 'active' : ''}
                  onClick={() => {
                    setModeMenuOpen(false)
                    onNavigateDiscover?.()
                  }}
                >
                  <Icon name="compass" size={16} />
                  <span>Discover communities</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            <span className="channel-symbol">
              <Icon name={symbolIcon} />
            </span>
            <strong>{title}</strong>
          </>
        )}
        {!isMobile && view !== 'home' && topicText && (
          <>
            <i />
            <span className="channel-topic">{topicText}</span>
          </>
        )}
      </div>

      {isMobile && view === 'social' && onSocialTabChange && (
        <nav className="topbar-social-tabs" aria-label="Threads timeline">
          {([
            { id: 'for-you', label: 'Saran' },
            { id: 'following', label: 'Mengikuti' },
            { id: 'latest', label: 'Teman' },
            { id: 'saved', label: 'Tersimpan' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={socialTab === tab.id}
              className={socialTab === tab.id ? 'active' : ''}
              onClick={() => onSocialTabChange(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      )}
      <div className="topbar-actions">
        {isMobile && view === 'home' && onOpenSettings && (
          <button type="button" className="topbar-settings-button" aria-label="Settings" title="Settings" onClick={onOpenSettings}>
            <Icon name="settings" size={19} />
          </button>
        )}
        {view === 'discover' || view === 'social' ? null : view === 'channel' || view === 'dm' ? (
          <>
            {!isMobile && (
              <>
                <button
                  type="button"
                  aria-label="Voice call"
                  title="Voice call"
                  onClick={onVoiceCallModal}
                >
                  <Icon name="phone" />
                </button>
                <button
                  type="button"
                  aria-label="Video call"
                  title="Video call"
                  onClick={onVideoCallModal}
                >
                  <Icon name="video" />
                </button>
                <button
                  type="button"
                  aria-label="Pinned messages"
                  title="Pinned messages"
                  onClick={onOpenPinned}
                >
                  <Icon name="pin" />
                </button>
                <span className="top-separator" />
              </>
            )}
            <button
              type="button"
              aria-label="Members"
              aria-pressed={membersOpen}
              title="Members"
              className={membersOpen ? 'active' : ''}
              onClick={onToggleMembers}
            >
              <Icon name="users" />
            </button>
            <button
              type="button"
              aria-label="Search"
              aria-pressed={searchOpen}
              title="Search"
              className={searchOpen ? 'active' : ''}
              onClick={onToggleSearch}
            >
              <Icon name="search" />
            </button>
            <button
              type="button"
              aria-label="Notifications"
              title="Notifications"
              onClick={onOpenNotifications}
            >
              <Icon name="bell" />
              {!notificationRead && <i className="notify-dot" />}
            </button>
            {!isMobile && (
              <button
                type="button"
                aria-label="Inbox"
                title="Inbox"
                onClick={onOpenInbox}
              >
                <Icon name="inbox" />
                {unreadCount > 0 && <i className="notify-dot" />}
              </button>
            )}
            <button
              type="button"
              aria-label="Copy link"
              title="Copy link"
              onClick={onCopyLink}
            >
              <Icon name="link" />
            </button>
          </>
        ) : null}
      </div>
    </header>
  )
}
