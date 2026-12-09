import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import '../App.css'
import '../Redesign.css'
import '../styles/adaptive.css'

import { fetchPublicUserProfile } from '../api/auth'
import { promoteChannelToWiki, promotePostToWiki, type ChannelResolution, clearChannelResolution, getChannelResolution, openThreadFromChannel, setChannelResolution } from '../api/moat'
import type { AuthSession } from '../api/client'
import { ApiError } from '../api/client'
import { deleteMessage as deleteChatMessage, editMessage as editChatMessage, listMessages, listPinnedMessages, mapChatMessage, pinMessage, postMessage, toggleMessageReaction, unpinMessage, uploadChatMedia, type ChatMessageWire } from '../api/chat'
import { createSocialPost, createSocialReply, deleteSocialPost, deleteSocialReply, listSocialActivity, listSocialPosts, toggleSocialAction, updateSocialPost, type SocialActivityItem } from '../api/social'
import { saveSticker } from '../api/stickers'
import { inspectZipFile } from '../utils/zipGuard'
import { createChannel as createChannelApi, createCommunity, createCommunityCategory, createCommunityEvent, createOrGetDm, deleteCommunity, getCommunityInvite, getCommunityMemberSettings, joinCommunity, leaveCommunity, listChannels, listCommunities, listCommunityCategories, listCommunityMembers, updateCommunity, updateCommunityMemberSettings, updateCommunityNickname, type CommunityCategory, type CommunityMemberSettings } from '../api/communities'
import type { ViewportInfo } from '../hooks/useViewport'
import type { Attachment, View } from '../types/common'
import type { Channel, Data, Message, User } from '../types/chat'
import type { SocialPost, SocialTab } from '../types/social'

import { roomKey } from '../constants/seedData'
import {
  loadData,
  loadFollowedHandles,
  saveData,
  saveFollowedHandles,
} from '../utils/storage'

import { Toast } from '../components/common/Toast'
import { ServerRail } from '../components/layout/ServerRail'
import { ChannelSidebar } from '../components/layout/ChannelSidebar'
import { Topbar } from '../components/layout/Topbar'
import { SearchStrip } from '../components/layout/SearchStrip'
import { MobileTabs, type MobileTab } from '../components/layout/MobileTabs'
import { ActionModal, type ActionModalType } from '../components/modals/ActionModal'
import { ServerOptionsDialog, type ServerOptionsDialogMode } from '../components/modals/ServerOptionsDialog'
import { CallModal } from '../components/modals/CallModal'

import { ChatPanel } from '../components/chat/ChatPanel'
import { MembersPanel } from '../components/chat/MembersPanel'
import { MemberProfile } from '../components/common/MemberProfile'
import { SocialFeed } from '../components/social/SocialFeed'
import { SocialAside } from '../components/social/SocialAside'
import { ChannelDirectory } from '../components/directories/ChannelDirectory'
import { PeopleDirectory } from '../components/directories/PeopleDirectory'
import { DiscoverView } from '../components/views/DiscoverView'
import { HomeView } from '../components/views/HomeView'
import { NotificationsView } from '../components/views/NotificationsView'
import { PinnedView } from '../components/views/PinnedView'
import { BotsView } from '../components/views/BotsView'
import { NotFoundView } from '../components/views/NotFoundView'
import { DevReasonModal } from '../components/modals/DevReasonModal'
import { DevGovernanceModal } from '../components/modals/DevGovernanceModal'
import { SettingsModal, type SettingsTab } from '../components/modals/SettingsModal'
import { SharePostModal } from '../components/modals/SharePostModal'
import {
  createContentReport,
  devDeleteChatMessage,
  devDeleteSocialPost,
  devDeleteSocialReply,
  listActiveOnDuty,
  startOnDuty,
  stopOnDuty,
  type ActiveOnDutySession,
} from '../api/dev'

interface WorkspacePageProps {
  session: AuthSession
  viewport: ViewportInfo
  sessionWarning?: string
  onRetrySessionCheck?: () => void
  onDismissSessionWarning?: () => void
  onLogout: () => Promise<void>
}

interface WorkspaceRoute {
  view: View
  serverId: string
  channelId: string
  dmId: string
  path?: string
}

const defaultWorkspaceRoute: WorkspaceRoute = {
  view: 'home',
  serverId: 'studio',
  channelId: 'general',
  dmId: 'mika',
}

function parseWorkspaceRoute(
  pathname: string,
  fallback: WorkspaceRoute = defaultWorkspaceRoute,
): WorkspaceRoute {
  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })

  if (segments.length === 0) return { ...fallback, view: 'home' }

  if (segments[0] === 'channels' && segments[1] === '@me') {
    if (segments.length === 2) return { ...fallback, view: 'home' }
    if (segments.length === 3 && segments[2]) {
      return { ...fallback, view: 'dm', dmId: segments[2] }
    }
    return { ...fallback, view: 'not-found', path: pathname }
  }

  if (segments[0] === 'channels' && segments.length === 3 && segments[1] && segments[2]) {
    return {
      ...fallback,
      view: 'channel',
      serverId: segments[1],
      channelId: segments[2],
    }
  }

  if (segments.length === 2 && segments[0] === 'directory' && segments[1] === 'channels') {
    return { ...fallback, view: 'channels' }
  }

  if (segments.length === 2 && segments[0] === 'directory' && segments[1] === 'people') {
    return { ...fallback, view: 'people' }
  }

  const staticRoutes: Record<string, View> = {
    discover: 'discover',
    social: 'social',
    settings: 'settings',
    activity: 'notifications',
    pinned: 'pinned',
    threads: 'social',
    bots: 'bots',
    dev: 'dev',
  }
  const view = segments.length === 1 ? staticRoutes[segments[0]] : undefined

  return view
    ? { ...fallback, view }
    : { ...fallback, view: 'not-found', path: pathname }
}

function buildWorkspacePath({ view, serverId, channelId, dmId, path }: WorkspaceRoute): string {
  switch (view) {
    case 'home':
      return '/channels/@me'
    case 'dm':
      return `/channels/@me/${encodeURIComponent(dmId)}`
    case 'channel':
      return `/channels/${encodeURIComponent(serverId)}/${encodeURIComponent(channelId)}`
    case 'discover':
      return '/discover'
    case 'social':
      return '/threads'
    case 'settings':
      return '/settings'
    case 'notifications':
      return '/activity'
    case 'pinned':
      return '/pinned'
    case 'channels':
      return '/directory/channels'
    case 'people':
      return '/directory/people'
    case 'bots':
      return '/bots'
    case 'dev':
      return '/dev'
    case 'not-found':
      return path ?? '/404'
    case 'profile':
      return '/settings'
  }
}

function mobileTabForView(view: View): MobileTab {
  if (view === 'home') return 'home'
  if (view === 'social') return 'social'
  if (view === 'channels') return 'channels'
  if (view === 'people') return 'people'
  return 'chat'
}

export function WorkspacePage({
  session,
  viewport,
  sessionWarning = '',
  onRetrySessionCheck,
  onDismissSessionWarning,
  onLogout,
}: WorkspacePageProps) {
  const { isMobile, isDesktop } = viewport
  const [data, setData] = useState<Data>(() => {
    const initial = loadData()
    return {
      ...initial,
      displayName: session.user.display_name || session.user.username || initial.displayName,
    }
  })
  const [people, setPeople] = useState<User[]>([])
  const [communityPeopleById, setCommunityPeopleById] = useState<Record<string, User[]>>({})
  const [selectedProfile, setSelectedProfile] = useState<User | null>(null)
  const [communityCategories, setCommunityCategories] = useState<Record<string, CommunityCategory[]>>({})
  const [serverMenuPreferences, setServerMenuPreferences] = useState<CommunityMemberSettings | null>(null)
  const [serverOptionsMode, setServerOptionsMode] = useState<ServerOptionsDialogMode | null>(null)
  const [serverOptionsBusy, setServerOptionsBusy] = useState(false)
  const [serverOptionsError, setServerOptionsError] = useState('')
  const [serverOptionsForm, setServerOptionsForm] = useState({
    name: '', description: '', isPublic: true, startsAt: '', location: '',
    notificationMode: 'mentions' as 'all' | 'mentions' | 'none', serverMuted: false,
    allowDirectMessages: true, allowMessageRequests: true, hideMutedChannels: false, nickname: '',
  })
  const [initialRoute] = useState<WorkspaceRoute>(() =>
    parseWorkspaceRoute(window.location.pathname),
  )
  const [view, setView] = useState<View>(initialRoute.view)
  const isDev = session.user.platform_role === 'dev'
  const [activeOnDuty, setActiveOnDuty] = useState<ActiveOnDutySession[]>([])
  const [sharePost, setSharePost] = useState<SocialPost | null>(null)
  const [inlineModAction, setInlineModAction] = useState<
    | { kind: 'dev_delete_post'; postId: string }
    | { kind: 'dev_delete_reply'; postId: string; replyId: string }
    | { kind: 'dev_delete_message'; message: Message }
    | { kind: 'start_on_duty'; communityId: string; serverName: string }
    | { kind: 'report_post'; postId: string }
    | { kind: 'report_reply'; replyId: string }
    | { kind: 'report_message'; messageId: string }
    | null
  >(null)

  const refreshOnDuty = useCallback(async () => {
    if (!isDev) return
    try {
      const list = await listActiveOnDuty()
      setActiveOnDuty(list)
    } catch {
      // Ignore transient errors
    }
  }, [isDev])

  useEffect(() => {
    void refreshOnDuty()
  }, [refreshOnDuty])
  const [pageTransition, setPageTransition] = useState<'slide-forward' | 'slide-backward' | null>(null)
  const previousViewRef = useRef<View>(initialRoute.view)

  useLayoutEffect(() => {
    const previousView = previousViewRef.current
    previousViewRef.current = view
    if (previousView === view) return
    const navbarOrder: View[] = ['home', 'channel', 'dm', 'social', 'channels', 'people', 'discover', 'settings', 'bots', 'notifications', 'pinned', 'profile']
    const previousIndex = navbarOrder.indexOf(previousView)
    const nextIndex = navbarOrder.indexOf(view)
    if (previousIndex >= 0 && nextIndex >= 0) {
      setPageTransition(nextIndex >= previousIndex ? 'slide-forward' : 'slide-backward')
    } else {
      setPageTransition('slide-forward')
    }
  }, [view])

  const [serverId, setServerId] = useState(initialRoute.serverId)
  const [channelId, setChannelId] = useState(initialRoute.channelId)
  const [dmId, setDmId] = useState(initialRoute.dmId)
  const [notFoundPath, setNotFoundPath] = useState(initialRoute.path ?? '')
  const [membersOpen, setMembersOpen] = useState(isDesktop)

  const [mobileTab, setMobileTab] = useState<MobileTab>(() =>
    mobileTabForView(initialRoute.view),
  )
  const [composer, setComposer] = useState('')
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [typingText, setTypingText] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [modal, setModal] = useState<ActionModalType | 'call' | null>(null)
  const [modalValue, setModalValue] = useState('')
  const [selectedChannelCategoryId, setSelectedChannelCategoryId] = useState('')
  const [serverCreateError, setServerCreateError] = useState('')
  const [serverCreating, setServerCreating] = useState(false)
  const [toast, setToast] = useState('')
  const [attachment, setAttachment] = useState<Attachment | null>(null)
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null)
  const [attachmentUploadProgress, setAttachmentUploadProgress] = useState<number | null>(null)
  const [attachmentUploadPhase, setAttachmentUploadPhase] = useState<'compressing' | 'uploading' | 'processing' | 'complete' | 'error' | null>(null)
  const [attachmentUploadDetail, setAttachmentUploadDetail] = useState<string | undefined>(undefined)
  const [attachmentUploadError, setAttachmentUploadError] = useState('')
  const attachmentUploadAbortRef = useRef<AbortController | null>(null)
  const [muted, setMuted] = useState(false)
  const [cameraOn, setCameraOn] = useState(false)
  const [screenSharing, setScreenSharing] = useState(false)
  const [profileMenu, setProfileMenu] = useState(false)
  const [settingsModalTab, setSettingsModalTab] = useState<SettingsTab | null>(null)
  const [devModalOpen, setDevModalOpen] = useState(false)
  const [userStatus, setUserStatus] = useState<User['status']>(() => {
    try {
      const saved = localStorage.getItem('codex_user_status_v1')
      if (saved === 'online' || saved === 'idle' || saved === 'dnd' || saved === 'invisible') return saved
    } catch {
      // ignore storage errors
    }
    return 'online'
  })
  const [serverMenuOpen, setServerMenuOpen] = useState(false)
  const [currentServerNickname, setCurrentServerNickname] = useState('')
  const [notificationRead, setNotificationRead] = useState(false)
  const [socialPosts, setSocialPosts] = useState<SocialPost[]>([])
  const [channelResolution, setChannelResolutionState] = useState<ChannelResolution | null>(null)
  const [channelResolutionLoading, setChannelResolutionLoading] = useState(false)
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  const [hasMoreOlderMessages, setHasMoreOlderMessages] = useState(true)
  const [socialActivities, setSocialActivities] = useState<SocialActivityItem[]>([])
  const [socialDraft, setSocialDraft] = useState('')
  const [socialTab, setSocialTab] = useState<SocialTab>('for-you')
  const [followedHandles, setFollowedHandles] = useState<string[]>(loadFollowedHandles)

  const messageInputRef = useRef<HTMLTextAreaElement>(null)
  const chatSocketRef = useRef<WebSocket | null>(null)
  const chatSocketReadyRef = useRef(false)
  const sendingMessageRef = useRef(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const feedRef = useRef<HTMLDivElement>(null)
  const historyScrollAnchorRef = useRef<{ key: string; height: number; top: number } | null>(null)
  const socialInputRef = useRef<HTMLTextAreaElement>(null)
  const blobUrlsRef = useRef<Set<string>>(new Set())
  const routeSyncReadyRef = useRef(false)

  const revokeBlobUrl = useCallback((url?: string) => {
    if (url && url.startsWith('blob:')) {
      URL.revokeObjectURL(url)
      blobUrlsRef.current.delete(url)
    }
  }, [])

  useEffect(() => {
    const urls = blobUrlsRef.current
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url)
      }
      urls.clear()
    }
  }, [])

  useEffect(() => {
    const meta = document.querySelector('meta[name="color-scheme"]')
    meta?.setAttribute('content', data.theme)
    return () => {
      meta?.setAttribute('content', 'light dark')
    }
  }, [data.theme])

  const notify = useCallback((text: string) => {
    setToast(text)
    window.setTimeout(() => setToast((curr) => (curr === text ? '' : curr)), 2600)
  }, [])

  const copyCurrentLink = useCallback(async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(window.location.href)
      notify('Link copied to clipboard')
    } catch {
      notify('Could not copy link. Check browser clipboard permissions.')
    }
  }, [notify])

  useEffect(() => {
    let cancelled = false

    const loadWorkspaceCommunities = async () => {
      try {
        const communities = await listCommunities()
        const mappedServers = communities.map((community) => ({
          id: community.id,
          name: community.name,
          abbr: community.name
            .split(/\s+/)
            .map((part) => part[0] ?? '')
            .join('')
            .slice(0, 3)
            .toUpperCase(),
          tone: 'community',
        }))
        const [channelEntries, categoryEntries, memberGroups] = await Promise.all([
          Promise.all(
            communities.map(async (community) => {
              const channelRows = await listChannels(community.id)
              return [
                community.id,
                channelRows.map((item) => ({
                  id: item.id,
                  name: item.name ?? 'unnamed',
                  type: item.channel_type === 'announcement' ? 'announcement' as const : 'text' as const,
                  categoryId: item.category_id,
                  categoryName: item.category_name,
                })),
              ] as const
            }),
          ),
          Promise.all(communities.map(async (community) => [community.id, await listCommunityCategories(community.id)] as const)),
          Promise.all(communities.map((community) => listCommunityMembers(community.id))),
        ])
        if (cancelled) return
        const communityPeopleEntries = communities.map((community, index) => [
          community.id,
          memberGroups[index].map((member) => ({
            id: member.id,
            name: member.display_name,
            username: member.username,
            avatarMediaId: member.avatar_media_id ?? undefined,
            initials: member.display_name
              .split(/\s+/)
              .map((part) => part[0] ?? '')
              .join('')
              .slice(0, 2)
              .toUpperCase(),
            tone: 'member',
            status: member.online ? 'online' as const : 'idle' as const,
            role: member.is_owner ? 'Server Owner' : member.role_name,
            roleColor: member.role_color ?? undefined,
            isOwner: member.is_owner,
            bio: member.bio,
            globalXp: member.global_xp,
            globalLevel: member.global_level,
            accountCreatedAt: member.created_at,
            serverJoinedAt: member.joined_at,
          })),
        ] as const)
        const memberMap = new Map<string, User>()
        for (const [, communityPeople] of communityPeopleEntries) {
          for (const member of communityPeople) {
            if (member.id !== session.user.id) memberMap.set(member.id, member)
          }
        }
        setCommunityPeopleById(Object.fromEntries(communityPeopleEntries))
        setPeople([...memberMap.values()])
        setCommunityCategories(Object.fromEntries(categoryEntries))
        setData((previous) => ({
          ...previous,
          servers: mappedServers,
          channels: {
            ...previous.channels,
            ...Object.fromEntries(channelEntries),
          },
        }))
      } catch (error) {
        if (cancelled) return
        if (error instanceof ApiError && error.status === 401) return
        notify(error instanceof Error ? error.message : 'Could not load your communities.')
      }
    }

    void loadWorkspaceCommunities()
    return () => {
      cancelled = true
    }
  }, [session.user.id, notify])

  useEffect(() => {
    const ok = saveData(data)
    if (!ok) {
      window.setTimeout(
        () => setToast('Browser storage is full. Remove large attachments to continue saving.'),
        0,
      )
    }
  }, [data])

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight
    }
  }, [view, serverId, channelId, dmId])

  useEffect(() => {
    if (view !== 'pinned') return
    let cancelled = false
    const targets = [
      ...data.servers.flatMap((serverItem) =>
        (data.channels[serverItem.id] ?? []).map((channelItem) => ({
          channelId: channelItem.id,
          scope: roomKey(serverItem.id, channelItem.id),
          direct: false,
        })),
      ),
      ...data.conversations.map((conversation) => ({
        channelId: conversation.id,
        scope: `dm:${conversation.id}`,
        direct: true,
      })),
    ]

    void Promise.all(
      targets.map(async (target) => ({
        ...target,
        messages: await listPinnedMessages(target.channelId).catch(() => []),
      })),
    ).then((results) => {
      if (cancelled) return
      setData((previous) => {
        const nextPins = { ...previous.pins }
        const nextMessages = { ...previous.messages }
        const nextDmMessages = { ...previous.dmMessages }
        for (const result of results) {
          nextPins[result.scope] = result.messages.map((message) => message.id)
          if (result.direct) {
            nextDmMessages[result.channelId] = result.messages
          } else {
            nextMessages[result.scope] = result.messages
          }
        }
        return { ...previous, pins: nextPins, messages: nextMessages, dmMessages: nextDmMessages }
      })
    }).catch((error: unknown) => {
      if (!cancelled) notify(error instanceof Error ? error.message : 'Pinned messages could not be loaded.')
    })

    return () => {
      cancelled = true
    }
  }, [view, data.servers, data.channels, data.conversations, notify])

  useEffect(() => {
    saveFollowedHandles(followedHandles)
  }, [followedHandles])

  useEffect(() => {
    if (view !== 'social') return
    let cancelled = false

    // The feed and activity sidebar are independent resources. A failure in
    // the activity endpoint must never prevent posts from rendering.
    void listSocialPosts(socialTab, session.user.username)
      .then((posts) => {
        if (!cancelled) setSocialPosts(posts)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          notify(error instanceof Error ? error.message : 'Failed to load social posts.')
        }
      })

    void listSocialActivity()
      .then((activities) => {
        if (!cancelled) setSocialActivities(activities)
      })
      .catch(() => {
        // Activity is supplementary; keep the Threads feed available.
        if (!cancelled) setSocialActivities([])
      })

    return () => {
      cancelled = true
    }
  }, [view, socialTab, session.user.id, session.user.username, notify])
  useEffect(() => {
    if (view !== 'dm' || !people.some((person) => person.id === dmId)) return
    if (data.conversations.some((conversation) => conversation.userId === dmId)) return

    let cancelled = false
    void createOrGetDm(dmId)
      .then((dm) => {
        if (cancelled) return
        setData((previous) => ({
          ...previous,
          conversations: [
            ...previous.conversations.filter((item) => item.userId !== dmId),
            { id: dm.channel_id, userId: dmId, lastMessage: '', unread: 0 },
          ],
        }))
      })
      .catch((error: unknown) => {
        if (!cancelled) notify(error instanceof Error ? error.message : 'Could not load direct message.')
      })
    return () => {
      cancelled = true
    }
  }, [view, dmId, people, data.conversations, notify])

  useEffect(() => {
    const nextPath = buildWorkspacePath({ view, serverId, channelId, dmId, path: notFoundPath })
    if (window.location.pathname !== nextPath) {
      if (routeSyncReadyRef.current) {
        window.history.pushState({ view }, '', nextPath)
      } else {
        window.history.replaceState({ view }, '', nextPath)
      }
    }
    routeSyncReadyRef.current = true
  }, [view, serverId, channelId, dmId, notFoundPath])

  useEffect(() => {
    const handlePopState = () => {
      const route = parseWorkspaceRoute(window.location.pathname, {
        view,
        serverId,
        channelId,
        dmId,
      })
      setView(route.view)
      setServerId(route.serverId)
      setChannelId(route.channelId)
      setDmId(route.dmId)
      setNotFoundPath(route.path ?? '')
      setMobileTab(mobileTabForView(route.view))
      
      setSearchOpen(false)
      setProfileMenu(false)
      setServerMenuOpen(false)
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [view, serverId, channelId, dmId])


  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(true)
      }
      if (e.key === 'Escape' && !document.querySelector('dialog:modal')) {
        
        setSearchOpen(false)
        setProfileMenu(false)
      setServerMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const server = data.servers.find((s) => s.id === serverId) ?? data.servers[0]

  useEffect(() => {
    let cancelled = false
    setServerMenuPreferences(null)
    setCurrentServerNickname('')
    if (!server?.id || view !== 'channel') return
    void Promise.all([
      getCommunityMemberSettings(server.id),
      listCommunityMembers(server.id),
    ]).then(([preferences, members]) => {
      if (cancelled) return
      setServerMenuPreferences(preferences)
      const ownMember = members.find((member) => member.id === session.user.id)
      const baseName = session.user.display_name || session.user.username
      const nickname = ownMember && ownMember.display_name !== baseName ? ownMember.display_name : ''
      setCurrentServerNickname(nickname)
      setServerOptionsForm((previous) => ({
        ...previous,
        notificationMode: preferences.notification_mode,
        serverMuted: preferences.is_muted,
        allowDirectMessages: preferences.allow_direct_messages,
        allowMessageRequests: preferences.allow_message_requests,
        hideMutedChannels: preferences.hide_muted_channels,
        nickname,
      }))
    }).catch((error) => {
      if (!cancelled && !(error instanceof ApiError && error.status === 401)) {
        notify(error instanceof Error ? error.message : 'Could not load server preferences.')
      }
    })
    return () => { cancelled = true }
  }, [server?.id, session.user.id, session.user.display_name, session.user.username, view, notify])

  const channels = useMemo(
    () => data.channels[server?.id ?? ''] ?? [],
    [data.channels, server?.id],
  )
  const channel = channels.find((c) => c.id === channelId && c.type !== 'voice') ?? channels.find((c) => c.type !== 'voice')
  const currentDm = people.find((p) => p.id === dmId)
  const currentServerPeople = server ? communityPeopleById[server.id] ?? [] : []
  const currentServerProfile = currentServerPeople.find((person) => person.id === session.user.id)
  const dmChannelId = data.conversations.find((conversation) => conversation.userId === dmId)?.id ?? dmId
  const key = view === 'dm' ? `dm:${dmChannelId}` : roomKey(server?.id ?? 'studio', channel?.id ?? 'general')
  const currentMessages = useMemo(() => {
    const allMessages = view === 'dm' ? (data.dmMessages[dmChannelId] ?? []) : (data.messages[key] ?? [])
    const query = search.trim().toLowerCase()
    return allMessages.filter(
      (m) => !query || `${m.text} ${m.author}`.toLowerCase().includes(query),
    )
  }, [data.dmMessages, data.messages, dmChannelId, key, search, view])

  const loadedMessages = view === 'dm' ? (data.dmMessages[dmChannelId] ?? []) : (data.messages[key] ?? [])

  const activeChatChannelId =
    view === 'dm'
      ? (data.conversations.find((conversation) => conversation.userId === dmId)?.id ?? null)
      : view === 'channel' && channel && channel.type !== 'voice'
        ? channel.id
        : null

  useEffect(() => {
    setHasMoreOlderMessages(true)
    historyScrollAnchorRef.current = null
  }, [activeChatChannelId])

  const loadOlderMessages = useCallback(async () => {
    if (!activeChatChannelId || loadingOlderMessages || !hasMoreOlderMessages) return
    const oldestSeq = loadedMessages[0]?.seqId
    if (!oldestSeq || oldestSeq <= 0) {
      setHasMoreOlderMessages(false)
      return
    }
    const container = feedRef.current
    historyScrollAnchorRef.current = container
      ? { key, height: container.scrollHeight, top: container.scrollTop }
      : null
    setLoadingOlderMessages(true)
    try {
      const older = await listMessages(activeChatChannelId, 0, 50, oldestSeq)
      if (older.length === 0) {
        historyScrollAnchorRef.current = null
        setHasMoreOlderMessages(false)
        return
      }
      setHasMoreOlderMessages(older.length >= 50)
      setData((previous) => {
        const current = view === 'dm'
          ? previous.dmMessages[dmChannelId] ?? []
          : previous.messages[key] ?? []
        const bySequence = new Map<string, Message>()
        for (const message of [...older, ...current]) {
          const identity = message.seqId && message.seqId > 0 ? `seq:${message.seqId}` : `id:${message.id}`
          bySequence.set(identity, message)
        }
        const merged = [...bySequence.values()].sort((a, b) => (a.seqId ?? 0) - (b.seqId ?? 0))
        return view === 'dm'
          ? { ...previous, dmMessages: { ...previous.dmMessages, [dmChannelId]: merged } }
          : { ...previous, messages: { ...previous.messages, [key]: merged } }
      })
    } catch (error) {
      historyScrollAnchorRef.current = null
      notify(error instanceof Error ? error.message : 'Could not load older messages.')
    } finally {
      setLoadingOlderMessages(false)
    }
  }, [activeChatChannelId, loadingOlderMessages, hasMoreOlderMessages, loadedMessages, feedRef, key, view, dmChannelId, notify])

  useLayoutEffect(() => {
    const anchor = historyScrollAnchorRef.current
    if (!anchor || anchor.key !== key) return
    const container = feedRef.current
    if (container) container.scrollTop = anchor.top + (container.scrollHeight - anchor.height)
    historyScrollAnchorRef.current = null
  }, [data.dmMessages, data.messages, key])

  useEffect(() => {
    if (!activeChatChannelId) {
      chatSocketReadyRef.current = false
      chatSocketRef.current?.close()
      chatSocketRef.current = null
      return
    }

    let disposed = false
    let retryTimer: number | null = null
    let heartbeatTimer: number | null = null
    let retryDelay = 500
    let socket: WebSocket | null = null

    const scopeKey = view === 'dm'
      ? activeChatChannelId
      : roomKey(server?.id ?? '', activeChatChannelId)

    const applyMessages = (wireMessages: ChatMessageWire[]) => {
      if (disposed || wireMessages.length === 0) return
      const mapped = wireMessages.map((item) => mapChatMessage(item, session.user.id))
      const highestSeq = wireMessages.reduce((max, item) => Math.max(max, item.seqId ?? 0), 0)
      if (highestSeq > 0 && socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'MARK_READ',
          channel_id: activeChatChannelId,
          seq_id: highestSeq,
        }))
      }
      setData((previous) => {
        const current = view === 'dm'
          ? previous.dmMessages[activeChatChannelId] ?? []
          : previous.messages[scopeKey] ?? []
        // A sequence number is unique within a channel. Use it to collapse replayed
        // history/PubSub deliveries even when the wire payload IDs differ.
        const bySequence = new Map<string, Message>()
        for (const message of [...current, ...mapped]) {
          const identity = message.seqId && message.seqId > 0
            ? `seq:${message.seqId}`
            : `id:${message.id}`
          bySequence.set(identity, message)
        }
        const nextMessages = [...bySequence.values()].sort((a, b) => (a.seqId ?? 0) - (b.seqId ?? 0))
        return view === 'dm'
          ? { ...previous, dmMessages: { ...previous.dmMessages, [activeChatChannelId]: nextMessages } }
          : { ...previous, messages: { ...previous.messages, [scopeKey]: nextMessages } }
      })
    }

    const connect = () => {
      if (disposed) return
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`)
      chatSocketRef.current = socket
      chatSocketReadyRef.current = false

      socket.onopen = () => {
        retryDelay = 500
        socket?.send(JSON.stringify({
          type: 'AUTH',
          access_token: session.access_token,
          device_id: session.device_id,
        }))
      }

      socket.onmessage = (event) => {
        let frame: {
          type?: string
          channelId?: string
          messages?: ChatMessageWire[]
          message?: ChatMessageWire | string
          id?: string
          code?: string
          messageText?: string
          messageId?: string
          pinned?: boolean
          reactions?: Record<string, string[]>
          userId?: string
        }
        try {
          frame = JSON.parse(String(event.data))
        } catch {
          return
        }

        if (frame.type === 'READY') {
          chatSocketReadyRef.current = true
          socket?.send(JSON.stringify({
            type: 'SUBSCRIBE_CHANNELS',
            channels: [{ channel_id: activeChatChannelId, last_seen_seq_id: 0 }],
          }))
          socket?.send(JSON.stringify({ type: 'FOCUS_CHANNEL', channel_id: activeChatChannelId }))
          heartbeatTimer = window.setInterval(() => {
            if (socket?.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'PING' }))
            }
          }, 25_000)
          return
        }

        if (frame.type === 'GAP_SYNC_BATCH' && frame.channelId === activeChatChannelId) {
          applyMessages(frame.messages ?? [])
          return
        }

        if (frame.type === 'MESSAGE_CREATE' && typeof frame.message !== 'string' && frame.message?.channelId === activeChatChannelId) {
          applyMessages([frame.message])
          return
        }

        if (frame.type === 'MESSAGE_UPDATE' && typeof frame.message !== 'string' && frame.message?.channelId === activeChatChannelId) {
          const updated = mapChatMessage(frame.message, session.user.id)
          setData((previous) => {
            const list = view === 'dm'
              ? previous.dmMessages[activeChatChannelId] ?? []
              : previous.messages[scopeKey] ?? []
            const next = list.map((item) => item.id === updated.id ? updated : item)
            return view === 'dm'
              ? { ...previous, dmMessages: { ...previous.dmMessages, [activeChatChannelId]: next } }
              : { ...previous, messages: { ...previous.messages, [scopeKey]: next } }
          })
          return
        }

        if (frame.type === 'TYPING_START' && frame.channelId === activeChatChannelId) {
          const senderId = typeof frame.userId === 'string' ? frame.userId : ''
          if (senderId && senderId !== session.user.id) {
            const sender = people.find((person) => person.id === senderId)
            setTypingText(sender ? `${sender.name} is typing…` : 'Someone is typing…')
            window.setTimeout(() => setTypingText(''), 2_000)
          }
          return
        }

        if (frame.type === 'MESSAGE_PIN_UPDATE' && frame.messageId && frame.channelId === activeChatChannelId) {
          setData((previous) => {
            const current = previous.pins[scopeKey] ?? []
            const next = frame.pinned
              ? (current.includes(frame.messageId!) ? current : [...current, frame.messageId!])
              : current.filter((id) => id !== frame.messageId)
            return { ...previous, pins: { ...previous.pins, [scopeKey]: next } }
          })
          return
        }

        if (frame.type === 'MESSAGE_REACTION_UPDATE' && frame.messageId && frame.channelId === activeChatChannelId) {
          const reactions = Object.fromEntries(
            Object.entries(frame.reactions ?? {}).map(([emoji, userIds]) => [
              emoji,
              userIds.map((userId) => userId === session.user.id ? 'self' : userId),
            ]),
          )
          setData((previous) => {
            const list = view === 'dm'
              ? previous.dmMessages[activeChatChannelId] ?? []
              : previous.messages[scopeKey] ?? []
            const next = list.map((item) => item.id === frame.messageId ? { ...item, reactions } : item)
            return view === 'dm'
              ? { ...previous, dmMessages: { ...previous.dmMessages, [activeChatChannelId]: next } }
              : { ...previous, messages: { ...previous.messages, [scopeKey]: next } }
          })
          return
        }

        if (frame.type === 'MESSAGE_DELETE' && frame.id && frame.channelId === activeChatChannelId) {
          setData((previous) => {
            const list = view === 'dm'
              ? previous.dmMessages[activeChatChannelId] ?? []
              : previous.messages[scopeKey] ?? []
            const next = list.filter((item) => item.id !== frame.id)
            return view === 'dm'
              ? { ...previous, dmMessages: { ...previous.dmMessages, [activeChatChannelId]: next } }
              : { ...previous, messages: { ...previous.messages, [scopeKey]: next } }
          })
          return
        }

        if (frame.type === 'ERROR') {
          if (frame.code === 'UNAUTHORIZED') {
            chatSocketReadyRef.current = false
            notify('Chat connection was rejected. Please sign in again.')
          } else {
            notify(typeof frame.message === 'string'
              ? frame.message
              : typeof frame.code === 'string'
                ? `Chat error: ${frame.code}`
                : 'The chat server rejected an event.')
          }
        }
      }

      socket.onclose = () => {
        chatSocketReadyRef.current = false
        if (heartbeatTimer !== null) {
          window.clearInterval(heartbeatTimer)
          heartbeatTimer = null
        }
        if (disposed) return
        retryTimer = window.setTimeout(connect, retryDelay)
        retryDelay = Math.min(10_000, retryDelay * 2)
      }

      socket.onerror = () => {
        socket?.close()
      }
    }

    connect()
    return () => {
      disposed = true
      chatSocketReadyRef.current = false
      if (retryTimer !== null) window.clearTimeout(retryTimer)
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer)
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
      if (chatSocketRef.current === socket) chatSocketRef.current = null
    }
  }, [
    activeChatChannelId,
    view,
    server?.id,
    dmId,
    session.access_token,
    session.device_id,
    session.user.id,
    people,
    notify,
  ])



  useEffect(() => {
    if (view !== 'channel' || !channel?.id) {
      setChannelResolutionState(null)
      setChannelResolutionLoading(false)
      return
    }
    let cancelled = false
    setChannelResolutionLoading(true)
    getChannelResolution(channel.id)
      .then((resolution) => {
        if (!cancelled) setChannelResolutionState(resolution)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setChannelResolutionState(null)
          notify(error instanceof Error ? error.message : 'Could not load channel resolution.')
        }
      })
      .finally(() => {
        if (!cancelled) setChannelResolutionLoading(false)
      })
    return () => { cancelled = true }
  }, [view, channel?.id, notify])

  const pinnedMessages = useMemo(
    () =>
      Object.entries(data.pins).flatMap(([scope, ids]) => {
        const list = scope.startsWith('dm:')
          ? (data.dmMessages[scope.slice(3)] ?? [])
          : (data.messages[scope] ?? [])
        return ids
          .map((id) => list.find((m) => m.id === id))
          .filter((m): m is Message => Boolean(m))
          .map((message) => ({ scope, message }))
      }),
    [data.pins, data.dmMessages, data.messages],
  )

  const title =
    view === 'home'
      ? 'Friends'
      : view === 'channel'
      ? channel?.name ?? 'general'
      : view === 'dm'
        ? currentDm?.name ?? 'Direct messages'
        : view === 'social'
          ? 'Threads'
          : view === 'bots'
            ? 'Bot Portal'
            : view === 'dev'
              ? 'Dev Governance Panel'
              : view === 'channels'
              ? 'Channels'
              : view === 'people'
                ? 'People'
                : view === 'discover'
                  ? 'Discover communities'
                  : view === 'notifications'
                    ? 'Activity'
                    : view === 'pinned'
                      ? 'Pinned messages'
                      : view === 'not-found'
                        ? 'Page not found'
                        : 'Settings'

  useEffect(() => {
    const pageTitle =
      view === 'channel'
        ? `#${channel?.name ?? 'channel'} · ${server?.name ?? 'Codex International'}`
        : view === 'dm'
          ? `${currentDm?.name ?? 'Direct messages'} · Codex International`
          : `${title} · Codex International`
    document.title = pageTitle
  }, [channel?.name, currentDm?.name, server?.name, title, view])

  const initials = data.displayName
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'ME'

  const currentUser = useMemo(
    () => ({
      id: session.user.id,
      name: currentServerNickname || data.displayName || session.user.display_name || session.user.username,
      initials,
      tone: 'self',
      status: userStatus,
      avatarMediaId: session.user.avatar_media_id ?? undefined,
      username: session.user.username,
      bio: session.user.bio,
      globalXp: session.user.global_xp,
      globalLevel: session.user.global_level,
      accountCreatedAt: session.user.created_at,
      serverJoinedAt: currentServerProfile?.serverJoinedAt,
      role: currentServerProfile?.role,
      roleColor: currentServerProfile?.roleColor,
      isOwner: currentServerProfile?.isOwner,
    }),
    [
      session.user.id,
      session.user.display_name,
      session.user.username,
      session.user.avatar_media_id,
      session.user.bio,
      session.user.global_xp,
      session.user.global_level,
      session.user.created_at,
      data.displayName,
      initials,
      currentServerNickname,
      currentServerProfile?.serverJoinedAt,
      currentServerProfile?.role,
      currentServerProfile?.roleColor,
      currentServerProfile?.isOwner,
      userStatus,
    ],
  )

  const handleStatusChange = (nextStatus: User['status']) => {
    setUserStatus(nextStatus)
    try {
      localStorage.setItem('codex_user_status_v1', nextStatus)
    } catch {
      // ignore storage errors
    }
  }

  const openSettingsModal = (tab: SettingsTab = 'account') => {
    setProfileMenu(false)
    setSettingsModalTab(tab)
  }

  const profileLookupRequestRef = useRef(0)

  const openProfile = async (userId: string) => {
    const requestId = ++profileLookupRequestRef.current
    const targetId = userId === 'self' ? session.user.id : userId
    const cachedProfile = targetId === session.user.id
      ? currentUser
      : currentServerPeople.find((person) => person.id === targetId)
        ?? people.find((person) => person.id === targetId)

    if (cachedProfile) {
      setSelectedProfile(cachedProfile)
      return
    }

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)) {
      notify('This member profile is unavailable.')
      return
    }

    try {
      const profile = await fetchPublicUserProfile(targetId)
      if (requestId !== profileLookupRequestRef.current) return
      const name = profile.display_name || profile.username
      const initials = name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0] ?? '').join('').toUpperCase() || 'U'
      setSelectedProfile({
        id: profile.id,
        name,
        initials,
        tone: 'member',
        avatarMediaId: profile.avatar_media_id ?? undefined,
        status: 'idle',
        role: profile.platform_role === 'dev' ? 'Developer' : 'Member',
        username: profile.username,
        bio: profile.bio,
        globalXp: profile.global_xp,
        globalLevel: profile.global_level,
        accountCreatedAt: profile.created_at,
      })
    } catch (error) {
      if (requestId !== profileLookupRequestRef.current) return
      notify(error instanceof Error ? error.message : 'Could not load this member profile.')
    }
  }


  const handleOpenTopicInThreads = async () => {
    if (!channel?.id) return
    try {
      const created = await openThreadFromChannel(channel.id)
      const latestPosts = await listSocialPosts('for-you', session.user.username)
      setSocialPosts(latestPosts)
      notify('Channel topic opened in Threads.')
      navigateView('social')
      window.history.replaceState({}, '', '/threads')
      void created
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not open this topic in Threads.')
    }
  }

  const handlePromoteChannelToWiki = async () => {
    if (!channel?.id) return
    const title = window.prompt('Wiki article title for this discussion')
    if (!title?.trim()) return
    const tagsInput = window.prompt('Optional tags, separated by commas') ?? ''
    const tags = [...new Set(tagsInput.split(',').map((tag) => tag.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))]
    try {
      const article = await promoteChannelToWiki(channel.id, { title: title.trim(), tags, is_public: true })
      notify('Discussion promoted to the public Knowledge Wiki.')
      window.history.pushState({}, '', `/wiki/${encodeURIComponent(article.slug)}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not promote this channel to Wiki.')
    }
  }

  const handlePromotePostToWiki = async (postId: string) => {
    const tagsInput = window.prompt('Optional Wiki tags, separated by commas') ?? ''
    const tags = [...new Set(tagsInput.split(',').map((tag) => tag.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))]
    try {
      const article = await promotePostToWiki(postId, { tags, is_public: true })
      notify('Threads post promoted to the public Knowledge Wiki.')
      window.history.pushState({}, '', `/wiki/${encodeURIComponent(article.slug)}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not promote this Threads post.')
    }
  }

  const handleLinkChannelResolution = async () => {
    if (!channel?.id) return
    const postId = window.prompt('Paste the Threads post ID to use as the resolution')
    if (!postId?.trim()) return
    const note = window.prompt('Resolution note (optional)') ?? ''
    try {
      const resolution = await setChannelResolution(channel.id, { post_id: postId.trim(), note })
      setChannelResolutionState(resolution)
      notify('Resolution thread linked to this channel.')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not link the resolution thread.')
    }
  }

  const handleClearChannelResolution = async () => {
    if (!channel?.id) return
    try {
      await clearChannelResolution(channel.id)
      setChannelResolutionState(null)
      notify('Channel resolution link removed.')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not remove the resolution link.')
    }
  }

  const canManageResolution = isDev || Boolean(currentServerProfile?.isOwner) ||
    /admin|moderator|superadmin/i.test(currentServerProfile?.role ?? '')

  const handleCreateCommunity = async () => {
    const name = modalValue.trim()
    if (!name || serverCreating) return
    setServerCreateError('')
    setServerCreating(true)
    try {
      const result = await createCommunity({ name })
      const community = result.community
      const server = {
        id: community.id,
        name: community.name,
        abbr: community.name
          .split(/\s+/)
          .map((part) => part[0] ?? '')
          .join('')
          .slice(0, 3)
          .toUpperCase(),
        tone: 'community',
      }
      setData((previous) => ({
        ...previous,
        servers: [...previous.servers.filter((item) => item.id !== server.id), server],
        channels: {
          ...previous.channels,
          [server.id]: [{ id: result.general_channel_id, name: 'general', type: 'text' }],
        },
      }))
      setServerId(server.id)
      setChannelId(result.general_channel_id)
      setView('channel')
      setMobileTab('chat')
      setModal(null)
      setModalValue('')
      setServerCreateError('')
      notify(`Created ${community.name}. Invite code: ${result.invite_code}`)
    } catch (error) {
      setServerCreateError(error instanceof Error ? error.message : 'Could not create community.')
    } finally {
      setServerCreating(false)
    }
  }

  const openServerOptions = async (mode: ServerOptionsDialogMode) => {
    if (!server) return
    setServerOptionsError('')
    try {
      const [preferences, communities, members] = await Promise.all([
        getCommunityMemberSettings(server.id),
        listCommunities(),
        listCommunityMembers(server.id),
      ])
      setServerMenuPreferences(preferences)
      const community = communities.find((item) => item.id === server.id)
      const ownMember = members.find((member) => member.id === session.user.id)
      const baseName = session.user.display_name || session.user.username
      const nickname = ownMember && ownMember.display_name !== baseName ? ownMember.display_name : ''
      setCurrentServerNickname(nickname)
      setServerOptionsForm((previous) => ({
        ...previous,
        name: mode === 'category' || mode === 'event' ? '' : (community?.name ?? server.name),
        description: mode === 'event' ? '' : (community?.description ?? ''),
        startsAt: mode === 'event' ? '' : previous.startsAt,
        location: mode === 'event' ? '' : previous.location,
        isPublic: community?.is_public ?? true,
        notificationMode: preferences.notification_mode,
        serverMuted: preferences.is_muted,
        allowDirectMessages: preferences.allow_direct_messages,
        allowMessageRequests: preferences.allow_message_requests,
        hideMutedChannels: preferences.hide_muted_channels,
        nickname,
      }))
      setServerOptionsMode(mode)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not load server options.')
    }
  }

  const handleSubmitServerOptions = async (event: FormEvent) => {
    event.preventDefault()
    if (!server || !serverOptionsMode || serverOptionsBusy) return
    setServerOptionsBusy(true)
    setServerOptionsError('')
    try {
      if (serverOptionsMode === 'settings') {
        const updated = await updateCommunity(server.id, {
          name: serverOptionsForm.name.trim(),
          description: serverOptionsForm.description.trim(),
          is_public: serverOptionsForm.isPublic,
        })
        setData((previous) => ({
          ...previous,
          servers: previous.servers.map((item) => item.id === server.id
            ? { ...item, name: updated.name, abbr: updated.name.split(/\s+/).map((part) => part[0] ?? '').join('').slice(0, 3).toUpperCase() }
            : item),
        }))
        notify('Server settings saved')
      } else if (serverOptionsMode === 'category') {
        const category = await createCommunityCategory(server.id, serverOptionsForm.name.trim())
        setCommunityCategories((previous) => ({
          ...previous,
          [server.id]: [...(previous[server.id] ?? []), category],
        }))
        notify(`Created category ${category.name}`)
      } else if (serverOptionsMode === 'event') {
        await createCommunityEvent(server.id, {
          name: serverOptionsForm.name.trim(),
          description: serverOptionsForm.description.trim(),
          starts_at: new Date(serverOptionsForm.startsAt).toISOString(),
          location: serverOptionsForm.location.trim(),
        })
        notify('Server event created')
      } else if (serverOptionsMode === 'notifications') {
        const updated = await updateCommunityMemberSettings(server.id, {
          notification_mode: serverOptionsForm.notificationMode,
          is_muted: serverOptionsForm.serverMuted,
          hide_muted_channels: serverOptionsForm.hideMutedChannels,
        })
        setServerMenuPreferences(updated)
        notify('Notification preferences saved')
      } else if (serverOptionsMode === 'privacy') {
        const updated = await updateCommunityMemberSettings(server.id, {
          allow_direct_messages: serverOptionsForm.allowDirectMessages,
          allow_message_requests: serverOptionsForm.allowMessageRequests,
        })
        setServerMenuPreferences(updated)
        notify('Privacy preferences saved')
      } else if (serverOptionsMode === 'profile') {
        const result = await updateCommunityNickname(server.id, serverOptionsForm.nickname)
        setCurrentServerNickname(result.nickname ?? '')
        notify(result.nickname ? 'Server nickname saved' : 'Server nickname cleared')
      }
      if (serverOptionsMode !== 'settings') setServerOptionsMode(null)
    } catch (error) {
      setServerOptionsError(error instanceof Error ? error.message : 'Server option could not be saved.')
    } finally {
      setServerOptionsBusy(false)
    }
  }

  const handleToggleHideMutedChannels = async () => {
    if (!server) return
    const nextValue = !Boolean(serverMenuPreferences?.hide_muted_channels)
    try {
      const updated = await updateCommunityMemberSettings(server.id, { hide_muted_channels: nextValue })
      setServerMenuPreferences(updated)
      setServerOptionsForm((previous) => ({ ...previous, hideMutedChannels: updated.hide_muted_channels }))
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not update channel visibility.')
    }
  }

  const removeActiveServerFromWorkspace = (communityId: string) => {
    const remaining = data.servers.filter((item) => item.id !== communityId)
    setData((previous) => ({
      ...previous,
      servers: previous.servers.filter((item) => item.id !== communityId),
      channels: Object.fromEntries(Object.entries(previous.channels).filter(([id]) => id !== communityId)),
    }))
    setCommunityCategories((previous) => {
      const next = { ...previous }
      delete next[communityId]
      return next
    })
    setServerMenuPreferences(null)
    setServerId(remaining[0]?.id ?? '')
    setChannelId(remaining[0] ? (data.channels[remaining[0].id]?.[0]?.id ?? '') : '')
    setView(remaining[0] ? 'channel' : 'home')
    setMobileTab(remaining[0] ? 'chat' : 'home')
  }

  const handleLeaveServer = async () => {
    if (!server || !window.confirm(`Leave ${server.name}? You will need an invite to rejoin.`)) return
    try {
      await leaveCommunity(server.id)
      const leavingName = server.name
      removeActiveServerFromWorkspace(server.id)
      notify(`Left ${leavingName}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not leave server.')
    }
  }

  const handleDeleteServer = async () => {
    if (!server || !window.confirm(`Delete ${server.name}? This permanently removes its channels, messages and members.`)) return
    try {
      await deleteCommunity(server.id)
      const deletedName = server.name
      removeActiveServerFromWorkspace(server.id)
      notify(`Deleted ${deletedName}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not delete server.')
    }
  }

  const handleOpenInvite = async () => {
    if (!server) return
    try {
      const result = await getCommunityInvite(server.id)
      setModalValue(result.invite_code)
      setModal('invite')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not create an invite.')
    }
  }

  const handleJoinCommunity = async () => {
    const raw = modalValue.trim()
    const inviteCode = raw.split(/[/?#]/).filter(Boolean).at(-1) ?? raw
    if (!inviteCode) return
    try {
      const joined = await joinCommunity(inviteCode)
      const community = (await listCommunities()).find((item) => item.id === joined.community_id)
      if (!community) throw new Error('Joined, but the community could not be loaded.')
      const [rows, categories] = await Promise.all([
        listChannels(community.id),
        listCommunityCategories(community.id),
      ])
      setCommunityCategories((previous) => ({ ...previous, [community.id]: categories }))
      const server = {
        id: community.id,
        name: community.name,
        abbr: community.name
          .split(/\s+/)
          .map((part) => part[0] ?? '')
          .join('')
          .slice(0, 3)
          .toUpperCase(),
        tone: 'community',
      }
      setData((previous) => ({
        ...previous,
        servers: [...previous.servers.filter((item) => item.id !== server.id), server],
        channels: {
          ...previous.channels,
          [server.id]: rows.map((item) => ({
            id: item.id,
            name: item.name ?? 'unnamed',
            type: item.channel_type === 'announcement' ? 'announcement' as const : 'text' as const,
          })),
        },
      }))
      setServerId(server.id)
      const firstChannel = rows[0]
      if (firstChannel) setChannelId(firstChannel.id)
      setView('channel')
      setMobileTab('chat')
      setModal(null)
      setModalValue('')
      notify(joined.already_member ? `Opened ${community.name}` : `Joined ${community.name}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not join community.')
    }
  }

  const sendMessage = async (e?: FormEvent) => {
    e?.preventDefault()
    const clean = composer.trim()
    if ((!clean && !attachment) || !activeChatChannelId) return

    if (editingId) {
      if (attachment) {
        notify('Remove the attachment before editing a message.')
        return
      }
      try {
        const updated = await editChatMessage(editingId, clean)
        const mapped = mapChatMessage(updated, session.user.id)
        setData((previous) => {
          const list = view === 'dm'
            ? previous.dmMessages[activeChatChannelId] ?? []
            : previous.messages[key] ?? []
          const next = list.map((item) => item.id === mapped.id ? mapped : item)
          return view === 'dm'
            ? { ...previous, dmMessages: { ...previous.dmMessages, [activeChatChannelId]: next } }
            : { ...previous, messages: { ...previous.messages, [key]: next } }
        })
        setEditingId(null)
        setComposer('')
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Message could not be edited.')
      }
      return
    }

    if (sendingMessageRef.current) return
    sendingMessageRef.current = true
    const clientMessageId = crypto.randomUUID()
    let attachmentUploadAttempted = false
    let attachmentUploadComplete = false
    try {
      let mediaId = attachment?.mediaId
      if (attachment && !mediaId) {
        if (!attachmentFile) throw new Error('Select the attachment again before sending.')
        const durationSecs = attachmentFile.type.startsWith('video/')
          ? await new Promise<number | undefined>((resolve) => {
              const videoEl = document.createElement('video')
              const probeUrl = URL.createObjectURL(attachmentFile)
              videoEl.preload = 'metadata'
              videoEl.onloadedmetadata = () => {
                URL.revokeObjectURL(probeUrl)
                resolve(Number.isFinite(videoEl.duration) ? Math.ceil(videoEl.duration) : undefined)
              }
              videoEl.onerror = () => {
                URL.revokeObjectURL(probeUrl)
                resolve(undefined)
              }
              videoEl.src = probeUrl
            })
          : undefined
        attachmentUploadAttempted = true
        attachmentUploadAbortRef.current?.abort()
        const uploadController = new AbortController()
        attachmentUploadAbortRef.current = uploadController
        setAttachmentUploadProgress(0)
        setAttachmentUploadPhase('compressing')
        setAttachmentUploadDetail(undefined)
        setAttachmentUploadError('')
        const uploaded = await uploadChatMedia(
          attachmentFile,
          activeChatChannelId,
          durationSecs,
          (progress) => {
            if (progress.phase === 'compressing') {
              setAttachmentUploadPhase('compressing')
              setAttachmentUploadDetail(progress.detail)
              setAttachmentUploadProgress(progress.percent)
              return
            }
            setAttachmentUploadDetail(undefined)
            setAttachmentUploadProgress(progress.percent)
            setAttachmentUploadPhase(progress.percent >= 100 ? 'processing' : 'uploading')
          },
          uploadController.signal,
        )
        attachmentUploadAbortRef.current = null
        attachmentUploadComplete = true
        setAttachmentUploadProgress(100)
        setAttachmentUploadPhase('complete')
        setAttachmentUploadDetail(undefined)
        mediaId = uploaded.attachment.id
        setAttachment((previous) => {
          if (!previous) return previous
          revokeBlobUrl(previous.url)
          return {
            ...previous,
            mediaId,
            url: uploaded.attachment.url,
            type: uploaded.attachment.mimeType,
            name: uploaded.attachment.name,
          }
        })
        setAttachmentFile(null)
      }

      const ack = await postMessage(activeChatChannelId, {
        client_msg_id: clientMessageId,
        content: clean,
        media_id: mediaId,
        reply_to_id: replyTo?.id,
      })
      const persisted = await listMessages(activeChatChannelId, Math.max(0, ack.seq_id - 1), 5)
      setData((previous) => {
        const current = view === 'dm'
          ? previous.dmMessages[activeChatChannelId] ?? []
          : previous.messages[key] ?? []
        const bySequence = new Map<string, Message>()
        for (const message of [...current, ...persisted]) {
          const identity = message.seqId && message.seqId > 0
            ? `seq:${message.seqId}`
            : `id:${message.id}`
          bySequence.set(identity, message)
        }
        const next = [...bySequence.values()].sort((a, b) => (a.seqId ?? 0) - (b.seqId ?? 0))
        return view === 'dm'
          ? { ...previous, dmMessages: { ...previous.dmMessages, [activeChatChannelId]: next } }
          : { ...previous, messages: { ...previous.messages, [key]: next } }
      })

      setComposer('')
      setReplyTo(null)
      setAttachment((previous) => {
        revokeBlobUrl(previous?.url)
        return null
      })
      setAttachmentFile(null)
      setAttachmentUploadProgress(null)
      setAttachmentUploadPhase(null)
      setAttachmentUploadError('')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Message could not be sent.'
      if (attachmentUploadAttempted && !attachmentUploadComplete) {
        setAttachmentUploadPhase('error')
        setAttachmentUploadError(message)
      } else {
        setAttachmentUploadProgress(null)
        setAttachmentUploadPhase(null)
        setAttachmentUploadError('')
      }
      notify(message)
    } finally {
      sendingMessageRef.current = false
    }
  }

  const pickServer = (id: string) => {
    setServerId(id)
    const first = (data.channels[id] ?? []).find((c) => c.type === 'text') ?? data.channels[id]?.[0]
    if (first) setChannelId(first.id)
    setView('channel')
    setMobileTab('chat')
    
  }

  const pickChannel = (c: Channel) => {
    if (c.type === 'voice') {
      notify(`Connected to ${c.name} voice preview`)
      
      return
    }
    setChannelId(c.id)
    setView('channel')
    setMobileTab('chat')
    
  }

  const openDm = async (target: string) => {
    const existing = data.conversations.find((conversation) =>
      conversation.userId === target || conversation.id === target,
    )
    const recipientId = existing?.userId ?? target
    const person = people.find((user) => user.id === recipientId)
    if (!person) {
      notify('That member is no longer available in your shared communities.')
      return
    }

    try {
      const dm = existing?.id
        ? { channel_id: existing.id }
        : await createOrGetDm(recipientId)
      setData((previous) => {
        const withoutDuplicate = previous.conversations.filter((item) => item.userId !== recipientId)
        return {
          ...previous,
          conversations: [
            ...withoutDuplicate,
            {
              id: dm.channel_id,
              userId: recipientId,
              lastMessage: existing?.lastMessage ?? '',
              unread: 0,
            },
          ],
        }
      })
      setDmId(recipientId)
      setView('dm')
      setMobileTab('chat')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not open direct message.')
    }
  }

  const discoverReturnRouteRef = useRef<WorkspaceRoute | null>(null)

  const navigateView = (nextView: View) => {
    if (nextView === 'discover') {
      discoverReturnRouteRef.current = { view, serverId, channelId, dmId, path: notFoundPath }
    }
    setView(nextView)
    if (nextView === 'social') setMobileTab('social')
    else if (nextView === 'channels') setMobileTab('channels')
    else if (nextView === 'people') setMobileTab('people')
    
  }

  const showMembersPanel = ((view === 'channel' && Boolean(server) && Boolean(channel)) || (view === 'dm' && Boolean(currentDm))) && membersOpen

  return (
    <div
      className={`app-shell theme-${data.theme} ${isMobile ? 'viewport-mobile' : 'viewport-desktop sidebar-persistent'} ${pageTransition ? `page-transition-${pageTransition}` : ''} view-${view} ${view === 'discover' ? 'has-no-channel-sidebar' : ''}`}
    >
      {!isMobile && (
        <ServerRail
          servers={data.servers}
          currentUser={currentUser}
          activeServerId={serverId}
          activeView={view}
          theme={data.theme}
          isMobile={isMobile}
          profileMenuOpen={
            profileMenu &&
            (view === 'discover' || view === 'channels' || view === 'people')
          }
          onSelectHome={() => {
            setView('home')
            setMobileTab('home')
          }}
          onSelectServer={pickServer}
          onCreateServer={() => {
            setServerCreateError('')
            setModal('server')
            setModalValue('')
          }}
          onNavigateDiscover={() => navigateView('discover')}
          onNavigateSocial={() => navigateView('social')}
          onToggleProfileMenu={() => {
            setServerMenuOpen(false)
            setProfileMenu((open) => !open)
          }}
          onOpenProfile={() => openProfile(session.user.id)}
          onEditProfile={() => openSettingsModal('profile')}
          onStatusChange={handleStatusChange}
          onToggleTheme={() => setData((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' }))}
          onNavigateSettings={() => openSettingsModal('account')}
          isDev={isDev}
          onNavigateDev={() => setDevModalOpen(true)}
          onLogout={() => void onLogout()}
        />
      )}

      {!isMobile && view !== 'discover' && (
        <ChannelSidebar
          currentUser={currentUser}
          view={view}
          server={server}
          channels={channels}
          categories={communityCategories[serverId] ?? []}
          channelId={channel?.id ?? ''}
          dmId={dmId}
          conversations={data.conversations}
          people={people}
          displayName={data.displayName}
          theme={data.theme}
          socialTab={socialTab}
          voiceId={null}
          muted={muted}
          deafened={false}
          profileMenuOpen={profileMenu}
          serverMenuOpen={serverMenuOpen}
          onToggleServerMenu={() => {
            setProfileMenu(false)
            setServerMenuOpen((open) => !open)
          }}
          onInvitePeople={() => void handleOpenInvite()}
          onOpenServerSettings={() => void openServerOptions('settings')}
          onCreateCategory={() => void openServerOptions('category')}
          onCreateEvent={() => void openServerOptions('event')}
          onOpenNotificationSettings={() => void openServerOptions('notifications')}
          onOpenPrivacySettings={() => void openServerOptions('privacy')}
          onEditServerProfile={() => void openServerOptions('profile')}
          onToggleHideMutedChannels={() => void handleToggleHideMutedChannels()}
          hideMutedChannels={serverMenuPreferences?.hide_muted_channels ?? false}
          canDeleteServer={serverMenuPreferences?.is_owner ?? false}
          onLeaveServer={() => void handleLeaveServer()}
          onDeleteServer={() => void handleDeleteServer()}
          onCopyServerId={() => {
            if (!server?.id) return
            void navigator.clipboard.writeText(server.id)
              .then(() => notify('Server ID copied'))
              .catch(() => notify('Could not copy server ID.'))
            setServerMenuOpen(false)
          }}
          onToggleProfileMenu={() => {
            setServerMenuOpen(false)
            setProfileMenu((open) => !open)
          }}
          onSelectSocialTab={setSocialTab}
          onOpenQuickSearch={() => {
            if (view === 'channel' || view === 'dm') {
              setSearchOpen(true)
            } else {
              setModal('dm')
              setModalValue('')
            }
          }}
          onSelectChannel={pickChannel}
          onOpenDm={openDm}
          onCreateChannelModal={() => {
            setModal('channel')
            setModalValue('')
            setSelectedChannelCategoryId('')
          }}
          onCreateChannelInCategory={(categoryId) => {
            if (!categoryId) {
              notify('Category not found. Refresh the server channel list and try again.')
              return
            }
            setSelectedChannelCategoryId(categoryId)
            setModal('channel')
            setModalValue('')
          }}
          onNewDmModal={() => {
            setModal('dm')
            setModalValue('')
          }}
          onVoiceChannelNotice={() => notify('Voice is not connected yet.')}
          onToggleMute={() => setMuted((value) => !value)}
          onToggleDeafen={() => notify('Deafen will be available when voice is connected.')}
          onDisconnectVoice={() => notify('No active voice connection.')}
          onNavigateHome={() => {
            setView('home')
            setMobileTab('home')
          }}
          onNavigateThreads={() => navigateView('social')}
          onNavigateSettings={() => openSettingsModal('account')}
          onNavigateDiscover={() => navigateView('discover')}
          onToggleTheme={() => setData((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' }))}
          onOpenProfile={() => openProfile(session.user.id)}
          onEditProfile={() => openSettingsModal('profile')}
          onStatusChange={handleStatusChange}
          onLogout={() => void onLogout()}
        />
      )}

      <main className="workspace">
        <Topbar
          view={view}
          title={title}
          channel={channel}
          isMobile={isMobile}
          membersOpen={membersOpen}
          searchOpen={searchOpen}
          notificationRead={notificationRead}
          unreadCount={data.conversations.reduce((acc, c) => acc + c.unread, 0)}
          socialTab={socialTab}
          onSocialTabChange={setSocialTab}
          onNavigateHome={() => {
            setView('home')
            setMobileTab('home')
          }}
          onNavigateSocial={() => navigateView('social')}
          onNavigateDiscover={() => navigateView('discover')}
          onBack={() => {
            const previous = discoverReturnRouteRef.current
            if (previous) {
              setView(previous.view)
              setServerId(previous.serverId)
              setChannelId(previous.channelId)
              setDmId(previous.dmId)
              setNotFoundPath(previous.path ?? '')
              setMobileTab(mobileTabForView(previous.view))
            } else {
              setView('home')
              setMobileTab('home')
            }
            
          }}
          onFocusSocialComposer={() => socialInputRef.current?.focus()}
          onVoiceCallModal={() => setModal('call')}
          onVideoCallModal={() => setModal('call')}
          onOpenPinned={() => navigateView('pinned')}
          onToggleMembers={() => setMembersOpen((v) => !v)}
          onToggleSearch={() => setSearchOpen((v) => !v)}
          onOpenNotifications={() => {
            setNotificationRead(true)
            navigateView('notifications')
          }}
          onOpenInbox={() => navigateView('dm')}
          onOpenSettings={() => openSettingsModal('account')}
          onCopyLink={() => void copyCurrentLink()}
        />

        {sessionWarning && (
          <div className="session-warning" role="alert">
            <div className="session-warning-copy">
              <strong>Session check unavailable</strong>
              <span>{sessionWarning}</span>
            </div>
            <div className="session-warning-actions">
              {onRetrySessionCheck && (
                <button type="button" onClick={onRetrySessionCheck}>Retry</button>
              )}
              {onDismissSessionWarning && (
                <button type="button" className="quiet" onClick={onDismissSessionWarning}>Dismiss</button>
              )}
            </div>
          </div>
        )}

        {searchOpen && (view === 'channel' || view === 'dm') && (
          <SearchStrip
            inputRef={searchInputRef}
            value={search}
            onChange={setSearch}
            onClose={() => {
              setSearchOpen(false)
              setSearch('')
            }}
          />
        )}

        <div className={`workspace-body ${!showMembersPanel && view !== 'social' ? 'workspace-body--single' : ''}`}>
          <section key={view} className="chat-panel">
            {view === 'not-found' ? (
              <NotFoundView
                path={notFoundPath || window.location.pathname}
                onGoHome={() => navigateView('home')}
                onGoBack={() => window.history.back()}
              />
            ) : view === 'home' ? (
              <HomeView
                conversations={data.conversations}
                people={people}
                onOpenDm={openDm}
                onBrowsePeople={() => navigateView('people')}
                onNotify={notify}
              />
            ) : view === 'social' ? (
              <SocialFeed
                currentUser={currentUser}
                onOpenProfile={(userId) => void openProfile(userId)}
                currentUsername={session.user.username}
                posts={socialPosts}
                socialTab={socialTab}
                followedHandles={followedHandles}
                composerRef={socialInputRef}
                draft={socialDraft}
                onDraftChange={setSocialDraft}
                onPublish={(e, payload, resetMedia) => {
                  e.preventDefault()
                  const text = socialDraft.trim()
                  if (!text && !payload.mediaUrl && !payload.sticker) return
                  setSocialDraft('')
                  void createSocialPost(
                    text,
                    session.user.username,
                    payload.mediaUrl,
                    payload.mediaAlt,
                    payload.sticker?.id,
                  )
                    .then((created) => {
                      setSocialPosts((prev) => [created, ...prev])
                      resetMedia()
                    })
                    .catch((error: unknown) => {
                      setSocialDraft(text)
                      notify(error instanceof Error ? error.message : 'Failed to publish post.')
                    })
                }}
                onTabChange={setSocialTab}
                onToggleFollow={(handle) =>
                  setFollowedHandles((prev) =>
                    prev.includes(handle) ? prev.filter((h) => h !== handle) : [...prev, handle],
                  )
                }
                onToggleAction={(id, action) => {
                  let snapshot: SocialPost | undefined
                  setSocialPosts((prev) =>
                    prev.map((p) => {
                      if (p.id !== id) return p
                      snapshot = p
                      if (action === 'liked') {
                        return { ...p, liked: !p.liked, likes: Math.max(0, p.likes + (p.liked ? -1 : 1)) }
                      }
                      if (action === 'reposted') {
                        return { ...p, reposted: !p.reposted, reposts: Math.max(0, p.reposts + (p.reposted ? -1 : 1)) }
                      }
                      return { ...p, saved: !p.saved }
                    }),
                  )
                  void toggleSocialAction(id, action)
                    .then((res) => {
                      setSocialPosts((prev) =>
                        prev.map((p) => {
                          if (p.id !== id) return p
                          return {
                            ...p,
                            likes: res.likes,
                            reposts: res.reposts,
                            liked: action === 'liked' ? res.active : p.liked,
                            reposted: action === 'reposted' ? res.active : p.reposted,
                            saved: action === 'saved' ? res.active : p.saved,
                          }
                        }),
                      )
                    })
                    .catch((error: unknown) => {
                      if (snapshot) {
                        const rollback = snapshot
                        setSocialPosts((prev) => prev.map((p) => (p.id === id ? rollback : p)))
                      }
                      notify(error instanceof Error ? error.message : 'Failed to update post.')
                    })
                }}
                onSubmitReply={(_e, postId, payload, reset) => {
                  void createSocialReply(postId, payload.text, {
                    parentReplyId: payload.parentReplyId,
                    mediaUrl: payload.mediaUrl,
                    mediaAlt: payload.mediaAlt,
                    stickerId: payload.sticker?.id,
                  })
                    .then((reply) => {
                      setSocialPosts((prev) =>
                        prev.map((p) =>
                          p.id === postId
                            ? { ...p, replies: [...p.replies, reply] }
                            : p,
                        ),
                      )
                      reset()
                    })
                    .catch((error: unknown) => {
                      notify(error instanceof Error ? error.message : 'Failed to post reply.')
                    })
                }}
                onDeletePost={(postId) => {
                  void deleteSocialPost(postId)
                    .then(() => {
                      setSocialPosts((prev) => prev.filter((p) => p.id !== postId))
                      notify('Post deleted.')
                    })
                    .catch((error: unknown) => {
                      notify(error instanceof Error ? error.message : 'Failed to delete post.')
                    })
                }}
                onEditPost={async (postId, content) => {
                  try {
                    const updated = await updateSocialPost(postId, content, session.user.username)
                    setSocialPosts((prev) => prev.map((p) => (p.id === postId ? updated : p)))
                    notify('Threads berhasil diperbarui.')
                  } catch (error: unknown) {
                    notify(error instanceof Error ? error.message : 'Failed to update post.')
                    throw error
                  }
                }}
                onDeleteReply={(postId, replyId) => {
                  void deleteSocialReply(replyId)
                    .then(() => {
                      setSocialPosts((prev) =>
                        prev.map((p) => {
                          if (p.id !== postId) return p
                          const toDelete = new Set<string>([replyId])
                          let added = true
                          while (added) {
                            added = false
                            for (const r of p.replies) {
                              if (r.parentReplyId && toDelete.has(r.parentReplyId) && !toDelete.has(r.id)) {
                                toDelete.add(r.id)
                                added = true
                              }
                            }
                          }
                          return {
                            ...p,
                            replies: p.replies.filter((r) => !toDelete.has(r.id)),
                          }
                        }),
                      )
                      notify('Reply deleted.')
                    })
                    .catch((error: unknown) => {
                      notify(error instanceof Error ? error.message : 'Failed to delete reply.')
                    })
                }}
                onSaveSticker={(stickerId) => {
                  void saveSticker(stickerId)
                    .then(() => notify('Sticker saved to your collection!'))
                    .catch((error: unknown) => {
                      notify(error instanceof Error ? error.message : 'Could not save sticker.')
                    })
                }}
                onShare={(postId) => {
                  const found = socialPosts.find((p) => p.id === postId)
                  if (found) setSharePost(found)
                }}
                onPromoteToWiki={handlePromotePostToWiki}
                onNotify={notify}
                isDev={isDev}
                onDevDeletePost={(postId) => setInlineModAction({ kind: 'dev_delete_post', postId })}
                onDevDeleteReply={(postId, replyId) =>
                  setInlineModAction({ kind: 'dev_delete_reply', postId, replyId })
                }
                onReportPost={(postId) => setInlineModAction({ kind: 'report_post', postId })}
                onReportReply={(replyId) => setInlineModAction({ kind: 'report_reply', replyId })}
              />
            ) : view === 'bots' ? (
              <BotsView currentUser={session.user} isMobile={isMobile} onNotify={notify} />
            ) : view === 'dev' && isDev ? (
              <HomeView
                conversations={data.conversations}
                people={people}
                onOpenDm={openDm}
                onBrowsePeople={() => navigateView('people')}
                onNotify={notify}
              />
            ) : view === 'channels' ? (
              <ChannelDirectory
                servers={data.servers}
                channels={data.channels}
                onSelectChannel={(ch, srvId) => {
                  setServerId(srvId)
                  pickChannel(ch)
                }}
                onCreateChannel={(srvId) => {
                  if (srvId) setServerId(srvId)
                  setModal('channel')
                  setModalValue('')
                }}
              />
            ) : view === 'people' ? (
              <PeopleDirectory
                people={people}
                onOpenDm={openDm}
                onInvite={() => void handleOpenInvite()}
              />
            ) : view === 'settings' ? (
              <HomeView
                conversations={data.conversations}
                people={people}
                onOpenDm={openDm}
                onBrowsePeople={() => navigateView('people')}
                onNotify={notify}
              />
            ) : view === 'discover' ? (
              <DiscoverView
                onCreateCommunity={() => {
                  setServerCreateError('')
                  setModal('server')
                  setModalValue('')
                }}
                onJoinCommunity={(s) => {
                  if (!data.servers.some((x) => x.id === s.id)) {
                    setData((prev) => ({
                      ...prev,
                      servers: [...prev.servers, s],
                      channels: { ...prev.channels, [s.id]: [{ id: 'general', name: 'general', type: 'text' }] },
                    }))
                  }
                  pickServer(s.id)
                  notify(`Joined ${s.name}`)
                }}
              />
            ) : view === 'notifications' ? (
              <NotificationsView
                onOpenChannel={(cid) => {
                  setView('channel')
                  setChannelId(cid)
                }}
                onOpenDm={openDm}
              />
            ) : view === 'pinned' ? (
              <PinnedView
                pinnedMessages={pinnedMessages}
                onOpenConversation={(scope) => {
                  if (scope.startsWith('dm:')) {
                    openDm(scope.slice(3))
                  } else {
                    const [srv, ch] = scope.split(':')
                    if (srv && ch) {
                      setServerId(srv)
                      setChannelId(ch)
                      setView('channel')
                    }
                  }
                }}
              />
            ) : (
              <ChatPanel
                currentUserId={session.user.id}
                currentUserAvatarMediaId={currentUser.avatarMediaId}
                onOpenProfile={openProfile}
                isDm={view === 'dm'}
                currentDm={currentDm}
                channel={channel}
                server={server}
                feedRef={feedRef}
                messageInputRef={messageInputRef}
                messages={currentMessages}
                loadingOlderMessages={loadingOlderMessages}
                hasMoreOlderMessages={hasMoreOlderMessages}
                onLoadOlderMessages={() => void loadOlderMessages()}
                onOpenTopicInThreads={() => void handleOpenTopicInThreads()}
                onPromoteChannelToWiki={() => void handlePromoteChannelToWiki()}
                channelResolution={channelResolution}
                channelResolutionLoading={channelResolutionLoading}
                canManageResolution={canManageResolution}
                onLinkResolution={() => void handleLinkChannelResolution()}
                onClearResolution={() => void handleClearChannelResolution()}
                pinnedMessageIds={data.pins[key] ?? []}
                composerText={composer}
                replyTo={replyTo}
                editingId={editingId}
                attachment={attachment}
                attachmentUploadProgress={attachmentUploadProgress}
                attachmentUploadPhase={attachmentUploadPhase}
                attachmentUploadDetail={attachmentUploadDetail}
                attachmentUploadError={attachmentUploadError}
                onCancelAttachmentUpload={() => {
                  attachmentUploadAbortRef.current?.abort()
                  attachmentUploadAbortRef.current = null
                  setAttachmentUploadProgress(null)
                  setAttachmentUploadPhase(null)
                  setAttachmentUploadDetail(undefined)
                  setAttachmentUploadError('')
                }}
                onComposerTextChange={(value) => {
                  setComposer(value)
                  if (value.trim() && chatSocketRef.current?.readyState === WebSocket.OPEN && chatSocketReadyRef.current && activeChatChannelId) {
                    chatSocketRef.current.send(JSON.stringify({
                      type: 'TYPING_START',
                      channel_id: activeChatChannelId,
                    }))
                  }
                }}
                onSendMessage={sendMessage}
                typingText={typingText}
                onCancelReply={() => setReplyTo(null)}
                onCancelEdit={() => {
                  setEditingId(null)
                  setComposer('')
                }}
                onAttachmentSelect={(file) => {
                  if (!file) return
                  setAttachmentUploadProgress(null)
                  setAttachmentUploadPhase(null)
                  setAttachmentUploadError('')
                  const isVideo = file.type.startsWith('video/')
                  const maxBytes = isVideo ? 200 * 1024 * 1024 : 10 * 1024 * 1024
                  if (file.size > maxBytes) {
                    notify(isVideo ? 'Videos are limited to 50 MB (Standard) / 200 MB (Pro).' : 'Attachments are limited to 10 MB.')
                    return
                  }
                  const supportedTypes = ['image/avif', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime', 'application/pdf', 'text/plain', 'text/csv', 'application/zip', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']
                  if (!supportedTypes.includes(file.type)) {
                    notify('Supported: images, videos (MP4/WEBM/MOV), PDF, TXT, CSV, ZIP, Word, Excel and PowerPoint.')
                    return
                  }
                  const isZipContainer =
                    file.type === 'application/zip' ||
                    file.type.startsWith('application/vnd.openxmlformats-officedocument.')
                  if (isZipContainer) {
                    const isOffice = file.type !== 'application/zip'
                    void inspectZipFile(file, isOffice)
                      .then(() => {
                        const zipUrl = URL.createObjectURL(file)
                        blobUrlsRef.current.add(zipUrl)
                        setAttachment((prev) => {
                          revokeBlobUrl(prev?.url)
                          return { name: file.name, type: file.type, url: zipUrl }
                        })
                        setAttachmentFile(file)
                      })
                      .catch((err) => {
                        notify(err instanceof Error ? err.message : 'Archive failed safety check.')
                      })
                    return
                  }
                  const url = URL.createObjectURL(file)
                  if (isVideo) {
                    const probe = document.createElement('video')
                    probe.preload = 'metadata'
                    probe.onloadedmetadata = () => {
                      if (Number.isFinite(probe.duration) && probe.duration > 300) {
                        URL.revokeObjectURL(url)
                        notify('Video duration cannot exceed 5 minutes (300 seconds).')
                        return
                      }
                      blobUrlsRef.current.add(url)
                      setAttachment((prev) => {
                        revokeBlobUrl(prev?.url)
                        return { name: file.name, type: file.type, url }
                      })
                      setAttachmentFile(file)
                    }
                    probe.onerror = () => {
                      URL.revokeObjectURL(url)
                      notify('Could not read video metadata.')
                    }
                    probe.src = url
                    return
                  }
                  blobUrlsRef.current.add(url)
                  setAttachment((prev) => {
                    revokeBlobUrl(prev?.url)
                    return { name: file.name, type: file.type, url }
                  })
                  setAttachmentFile(file)
                }}
                onRemoveAttachment={() => {
                  setAttachmentUploadProgress(null)
                  setAttachmentUploadPhase(null)
                  setAttachmentUploadError('')
                  setAttachment((prev) => {
                    revokeBlobUrl(prev?.url)
                    return null
                  })
                  setAttachmentFile(null)
                }}
                onAddEmoji={(emoji) => setComposer((v) => `${v} ${emoji}`)}
                onSendSticker={(sticker) => {
                  if (!activeChatChannelId) return
                  const content = `[sticker:${sticker.id}:${sticker.media_url}]`
                  void postMessage(activeChatChannelId, {
                    client_msg_id: crypto.randomUUID(),
                    content,
                  })
                    .then((ack) =>
                      listMessages(activeChatChannelId, Math.max(0, ack.seq_id - 1), 5),
                    )
                    .then((persisted) => {
                      const key = roomKey(serverId, channel?.id ?? '')
                      setData((previous) => {
                        const current =
                          view === 'dm'
                            ? previous.dmMessages[activeChatChannelId] ?? []
                            : previous.messages[key] ?? []
                        const bySequence = new Map<string, Message>()
                        for (const message of [...current, ...persisted]) {
                          const identity =
                            message.seqId && message.seqId > 0
                              ? `seq:${message.seqId}`
                              : `id:${message.id}`
                          bySequence.set(identity, message)
                        }
                        const next = [...bySequence.values()].sort(
                          (a, b) => (a.seqId ?? 0) - (b.seqId ?? 0),
                        )
                        return view === 'dm'
                          ? {
                              ...previous,
                              dmMessages: { ...previous.dmMessages, [activeChatChannelId]: next },
                            }
                          : { ...previous, messages: { ...previous.messages, [key]: next } }
                      })
                    })
                    .catch((error: unknown) => {
                      notify(error instanceof Error ? error.message : 'Could not send sticker.')
                    })
                }}
                onReact={(id, emoji) => {
                  void (async () => {
                    try {
                      const result = await toggleMessageReaction(id, emoji)
                      const reactions = Object.fromEntries(
                        Object.entries(result.reactions).map(([reaction, userIds]) => [
                          reaction,
                          userIds.map((userId) => userId === session.user.id ? 'self' : userId),
                        ]),
                      )
                      setData((previous) => {
                        const list = view === 'dm' ? (previous.dmMessages[dmChannelId] ?? []) : (previous.messages[key] ?? [])
                        const nextList = list.map((message) => message.id === id ? { ...message, reactions } : message)
                        return view === 'dm'
                          ? { ...previous, dmMessages: { ...previous.dmMessages, [dmChannelId]: nextList } }
                          : { ...previous, messages: { ...previous.messages, [key]: nextList } }
                      })
                    } catch (error) {
                      notify(error instanceof Error ? error.message : 'Reaction could not be saved.')
                    }
                  })()
                }}
                onReply={setReplyTo}
                onEdit={(m) => {
                  setEditingId(m.id)
                  setComposer(m.text)
                  messageInputRef.current?.focus()
                }}
                onRemove={(m) => {
                  void (async () => {
                    try {
                      await deleteChatMessage(m.id)
                      setData((prev) => {
                        const list = view === 'dm' ? (prev.dmMessages[dmChannelId] ?? []) : (prev.messages[key] ?? [])
                        const nextList = list.filter((item) => item.id !== m.id)
                        return view === 'dm'
                          ? { ...prev, dmMessages: { ...prev.dmMessages, [dmChannelId]: nextList } }
                          : { ...prev, messages: { ...prev.messages, [key]: nextList } }
                      })
                    } catch (error) {
                      notify(error instanceof Error ? error.message : 'Message could not be deleted.')
                    }
                  })()
                }}
                onTogglePin={(m) => {
                  void (async () => {
                    const isPinned = (data.pins[key] ?? []).includes(m.id)
                    try {
                      if (isPinned) await unpinMessage(m.id)
                      else await pinMessage(m.id)
                      setData((previous) => {
                        const current = previous.pins[key] ?? []
                        const next = isPinned
                          ? current.filter((item) => item !== m.id)
                          : [...current, m.id]
                        return { ...previous, pins: { ...previous.pins, [key]: next } }
                      })
                    } catch (error) {
                      notify(error instanceof Error ? error.message : 'Pin change could not be saved.')
                    }
                  })()
                }}
                onOpenPinnedView={() => navigateView('pinned')}
                onInvite={() => void handleOpenInvite()}
                onNotify={notify}
                onDiscoverCommunities={() => navigateView('discover')}
                onBrowseChannels={() => navigateView('channels')}
                onBrowsePeople={() => navigateView('people')}
                isDev={isDev}
                isOnDutyForServer={Boolean(server && activeOnDuty.some((s) => s.community_id === server.id))}
                onToggleServerOnDuty={() => {
                  if (!server) return
                  const active = activeOnDuty.some((s) => s.community_id === server.id)
                  if (active) {
                    void stopOnDuty(server.id)
                      .then(() => refreshOnDuty())
                      .then(() => notify(`On-Duty ended for ${server.name}`))
                      .catch((err: unknown) =>
                        notify(err instanceof Error ? err.message : 'Failed to stop On-Duty'),
                      )
                  } else {
                    setInlineModAction({
                      kind: 'start_on_duty',
                      communityId: server.id,
                      serverName: server.name,
                    })
                  }
                }}
                onDevDeleteMessage={(m) => setInlineModAction({ kind: 'dev_delete_message', message: m })}
                onReportMessage={(m) => setInlineModAction({ kind: 'report_message', messageId: m.id })}
              />
            )}
          </section>

          {!isMobile && view === 'social' && (
            <SocialAside
              followedHandles={followedHandles}
              activities={socialActivities}
              onFocusComposer={() => socialInputRef.current?.focus()}
              onToggleFollow={(handle) =>
                setFollowedHandles((prev) =>
                  prev.includes(handle) ? prev.filter((h) => h !== handle) : [...prev, handle],
                )
              }
              onSelectTopic={(topic) => {
                setSocialDraft((d) => (d ? `${d} ${topic}` : topic))
                socialInputRef.current?.focus()
              }}
            />
          )}

          {showMembersPanel && (
            <MembersPanel
              isDm={view === 'dm'}
              currentUser={currentUser}
              currentDmUser={currentDm}
              people={view === 'dm' ? people : currentServerPeople}
              mobileOpen={membersOpen}
              onClose={() => setMembersOpen(false)}
              onInvite={() => void handleOpenInvite()}
              onOpenProfile={openProfile}
            />
          )}
        </div>

        {isMobile && view !== 'discover' && (
          <MobileTabs
            activeTab={mobileTab}
            onSelectTab={(tab) => {
              setMobileTab(tab)
              if (tab === 'home') setView('home')
              if (tab === 'chat') setView('channel')
              if (tab === 'social') {
                setView('social')
                setSocialTab('for-you')
              }
              if (tab === 'channels') setView('channels')
              if (tab === 'people') setView('people')
              
            }}
          />
        )}
      </main>

      {modal === 'call' && (
        <CallModal
          muted={muted}
          cameraOn={cameraOn}
          screenSharing={screenSharing}
          onToggleMute={() => setMuted((v) => !v)}
          onToggleCamera={() => setCameraOn((v) => !v)}
          onToggleScreenShare={() => setScreenSharing((v) => !v)}
          onClose={() => {
            setMuted(false)
            setCameraOn(false)
            setScreenSharing(false)
            setModal(null)
          }}
        />
      )}

      {serverOptionsMode && server && (
        <ServerOptionsDialog
          mode={serverOptionsMode}
          serverName={server.name}
          communityId={server.id}
          currentUserId={session.user.id}
          isOwner={Boolean(serverMenuPreferences?.is_owner)}
          canManageRoles={Boolean(serverMenuPreferences?.can_manage_roles)}
          {...serverOptionsForm}
          busy={serverOptionsBusy}
          error={serverOptionsError}
          onChangeName={(name) => setServerOptionsForm((previous) => ({ ...previous, name }))}
          onChangeDescription={(description) => setServerOptionsForm((previous) => ({ ...previous, description }))}
          onChangePublic={(isPublic) => setServerOptionsForm((previous) => ({ ...previous, isPublic }))}
          onChangeStartsAt={(startsAt) => setServerOptionsForm((previous) => ({ ...previous, startsAt }))}
          onChangeLocation={(location) => setServerOptionsForm((previous) => ({ ...previous, location }))}
          onChangeNotificationMode={(notificationMode) => setServerOptionsForm((previous) => ({ ...previous, notificationMode }))}
          onChangeServerMuted={(serverMuted) => setServerOptionsForm((previous) => ({ ...previous, serverMuted }))}
          onChangeAllowDirectMessages={(allowDirectMessages) => setServerOptionsForm((previous) => ({ ...previous, allowDirectMessages }))}
          onChangeAllowMessageRequests={(allowMessageRequests) => setServerOptionsForm((previous) => ({ ...previous, allowMessageRequests }))}
          onChangeHideMutedChannels={(hideMutedChannels) => setServerOptionsForm((previous) => ({ ...previous, hideMutedChannels }))}
          onChangeNickname={(nickname) => setServerOptionsForm((previous) => ({ ...previous, nickname }))}
          onSubmit={(event) => void handleSubmitServerOptions(event)}
          onCreateChannel={() => {
            setServerOptionsMode(null)
            setSelectedChannelCategoryId('')
            setModalValue('')
            setModal('channel')
          }}
          onCreateCategory={() => void openServerOptions('category')}
          onCreateEvent={() => void openServerOptions('event')}
          onDeleteServer={() => {
            setServerOptionsMode(null)
            void handleDeleteServer()
          }}
          onLeaveServer={() => {
            setServerOptionsMode(null)
            void handleLeaveServer()
          }}
          onClose={() => setServerOptionsMode(null)}
        />
      )}

      {modal && modal !== 'call' && (
        <ActionModal
          type={modal}
          value={modalValue}
          people={people}
          categories={communityCategories[serverId] ?? []}
          selectedCategoryId={selectedChannelCategoryId}
          onChangeCategoryId={setSelectedChannelCategoryId}
          serverError={modal === 'server' ? serverCreateError : ''}
          creatingServer={modal === 'server' && serverCreating}
          onChangeValue={(value) => {
            setModalValue(value)
            if (modal === 'server') setServerCreateError('')
          }}
          onCreateServer={() => void handleCreateCommunity()}
          onJoinServer={() => void handleJoinCommunity()}
          onCopyInvite={() => {
            void navigator.clipboard.writeText(modalValue)
              .then(() => notify('Invite code copied'))
              .catch(() => notify('Could not copy invite code.'))
          }}
          onSubmit={(e) => {
            e.preventDefault()
            if (modal === 'invite') {
              setModal(null)
              return
            }
            if (modal === 'dm') {
              if (modalValue && people.some((person) => person.id === modalValue)) {
                openDm(modalValue)
              } else {
                notify('No contacts are available yet. The people API is not connected.')
              }
              setModal(null)
              setModalValue('')
              return
            }
            if (modal === 'channel') {
              if (!server?.id) {
                notify('Select a server before creating a channel.')
                return
              }
              void (async () => {
                try {
                  const result = await createChannelApi(server.id, {
                    name: modalValue.trim(),
                    category_id: selectedChannelCategoryId || null,
                  })
                  const created = result.channel
                  setData((previous) => ({
                    ...previous,
                    channels: {
                      ...previous.channels,
                      [server.id]: [
                        ...(previous.channels[server.id] ?? []),
                        {
                          id: created.id,
                          name: created.name ?? modalValue.trim(),
                          type: created.channel_type === 'announcement' ? 'announcement' : 'text',
                          categoryId: created.category_id,
                          categoryName: created.category_name,
                        },
                      ],
                    },
                  }))
                  setChannelId(created.id)
                  setView('channel')
                  setMobileTab('chat')
                  setModal(null)
                  setModalValue('')
                  notify(`Created #${created.name ?? modalValue.trim()}`)
                } catch (error) {
                  notify(error instanceof Error ? error.message : 'Could not create channel.')
                }
              })()
              return
            }
          }}
          onClose={() => {
            setModal(null)
            setModalValue('')
            setSelectedChannelCategoryId('')
          }}
        />
      )}

      {selectedProfile && (
        <MemberProfile
          user={selectedProfile.id === session.user.id ? currentUser : selectedProfile}
          serverName={view === 'channel' ? server?.name : undefined}
          isSelf={selectedProfile.id === session.user.id}
          communityId={view === 'channel' ? server?.id : undefined}
          canModerate={view === 'channel' && Boolean(server) && (isDev || Boolean(currentServerProfile?.isOwner) || /admin|moderator|superadmin/i.test(currentServerProfile?.role ?? ''))}
          onNotify={notify}
          onClose={() => {
            profileLookupRequestRef.current += 1
            setSelectedProfile(null)
          }}
          onEditProfile={() => openSettingsModal('profile')}
          onMessage={() => {
            const targetId = selectedProfile.id
            setSelectedProfile(null)
            void openDm(targetId)
          }}
          onCopyId={() => {
            void navigator.clipboard.writeText(selectedProfile.id)
              .then(() => notify('User ID copied'))
              .catch(() => notify('Could not copy user ID.'))
          }}
        />
      )}

      <DevReasonModal
        open={Boolean(inlineModAction)}
        title={
          inlineModAction?.kind === 'dev_delete_post'
            ? 'Dev Delete Post'
            : inlineModAction?.kind === 'dev_delete_reply'
              ? 'Dev Delete Reply'
              : inlineModAction?.kind === 'dev_delete_message'
                ? 'Dev Delete Chat Message'
                : inlineModAction?.kind === 'start_on_duty'
                  ? `Start On-Duty · ${inlineModAction.serverName}`
                  : 'Report Content'
        }
        confirmLabel={
          inlineModAction?.kind === 'start_on_duty'
            ? 'Start On-Duty'
            : inlineModAction?.kind.startsWith('report_')
              ? 'Submit Report'
              : 'Delete'
        }
        confirmTone={inlineModAction?.kind === 'start_on_duty' ? 'primary' : 'danger'}
        onClose={() => setInlineModAction(null)}
        onConfirm={async (reason) => {
          if (!inlineModAction) return
          if (inlineModAction.kind === 'dev_delete_post') {
            await devDeleteSocialPost(inlineModAction.postId, reason)
            setSocialPosts((prev) => prev.filter((p) => p.id !== inlineModAction.postId))
            notify('Post deleted by Dev.')
          } else if (inlineModAction.kind === 'dev_delete_reply') {
            await devDeleteSocialReply(inlineModAction.replyId, reason)
            setSocialPosts((prev) =>
              prev.map((p) =>
                p.id !== inlineModAction.postId
                  ? p
                  : { ...p, replies: p.replies.filter((r) => r.id !== inlineModAction.replyId) },
              ),
            )
            notify('Reply deleted by Dev.')
          } else if (inlineModAction.kind === 'dev_delete_message') {
            await devDeleteChatMessage(inlineModAction.message.id, reason)
            setData((prev) => {
              const list = prev.messages[key] ?? []
              return {
                ...prev,
                messages: { ...prev.messages, [key]: list.filter((item) => item.id !== inlineModAction.message.id) },
              }
            })
            notify('Message deleted by On-Duty Dev.')
          } else if (inlineModAction.kind === 'start_on_duty') {
            await startOnDuty(inlineModAction.communityId, reason, 60)
            await refreshOnDuty()
            notify(`On-Duty active in ${inlineModAction.serverName}`)
          } else if (inlineModAction.kind === 'report_post') {
            await createContentReport('social_post', inlineModAction.postId, reason)
            notify('Report submitted.')
          } else if (inlineModAction.kind === 'report_reply') {
            await createContentReport('social_reply', inlineModAction.replyId, reason)
            notify('Report submitted.')
          } else if (inlineModAction.kind === 'report_message') {
            await createContentReport('chat_message', inlineModAction.messageId, reason)
            notify('Report submitted.')
          }
        }}
      />

      <SharePostModal
        post={sharePost}
        servers={data.servers}
        channelsByServer={data.channels}
        onClose={() => setSharePost(null)}
        onNotify={notify}
      />

      <SettingsModal
        open={view === 'settings' || settingsModalTab !== null}
        initialTab={settingsModalTab ?? 'account'}
        authUser={session.user}
        currentUser={currentUser}
        theme={data.theme}
        muted={muted}
        deafened={false}
        userStatus={userStatus}
        socialStats={{
          postsCount: socialPosts.length,
          savedCount: socialPosts.filter((p) => p.saved).length,
          followingCount: followedHandles.length,
          serversCount: data.servers.length,
        }}
        onClose={() => {
          setSettingsModalTab(null)
          if (view === 'settings') navigateView('social')
        }}
        onDisplayNameChange={(name) => {
          setData((prev) => ({ ...prev, displayName: name }))
          const nextInitials =
            name
              .split(/\s+/)
              .filter(Boolean)
              .map((w) => w[0])
              .join('')
              .slice(0, 2)
              .toUpperCase() || 'ME'
          setSocialPosts((prev) =>
            prev.map((p) => {
              const isMine = p.handle === session.user.username
              const repliesChanged = p.replies.some((r) => r.handle === session.user.username)
              if (!isMine && !repliesChanged) return p
              return {
                ...p,
                ...(isMine ? { author: name, initials: nextInitials } : {}),
                replies: repliesChanged
                  ? p.replies.map((r) =>
                      r.handle === session.user.username ? { ...r, author: name } : r,
                    )
                  : p.replies,
              }
            }),
          )
        }}
        onToggleTheme={() =>
          setData((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' }))
        }
        onToggleMute={() => setMuted((value) => !value)}
        onToggleDeafen={() => notify('Deafen will be available when voice is connected.')}
        onStatusChange={handleStatusChange}
        onOpenThreads={() => navigateView('social')}
        onNotify={notify}
        onLogout={() => void onLogout()}
      />

      {isDev && (
        <DevGovernanceModal
          open={view === 'dev' || devModalOpen}
          currentUser={session.user}
          servers={data.servers}
          activeOnDuty={activeOnDuty}
          onClose={() => {
            setDevModalOpen(false)
            if (view === 'dev') navigateView('social')
          }}
          onRefreshOnDuty={refreshOnDuty}
          onToast={notify}
        />
      )}

      <Toast message={toast} onClose={() => setToast('')} />
    </div>
  )
}
