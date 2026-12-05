import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject, type TouchEvent } from 'react'
import { extractHashtags } from '../common/TaggedText'
import type { MentionCandidate } from '../common/TagAutocomplete'
import type { SocialActivityItem } from '../../api/social'
import { SocialAside } from './SocialAside'
import { SocialComposer, type SocialPublishPayload, type SocialReplyPayload } from './SocialComposer'
import { SocialPostCard, type ReplySubmitPayload } from './SocialPostCard'
import type { User } from '../../types/chat'
import type { SocialPost, SocialTab } from '../../types/social'

const tabs: { id: SocialTab; label: string }[] = [
  { id: 'for-you', label: 'Saran' },
  { id: 'following', label: 'Mengikuti' },
  { id: 'latest', label: 'Teman' },
  { id: 'saved', label: 'Tersimpan' },
]

interface SocialFeedProps {
  currentUser: User
  onOpenProfile: (userId: string) => void
  currentUsername: string
  posts: SocialPost[]
  activities?: SocialActivityItem[]
  socialTab: SocialTab
  followedHandles: string[]
  composerRef: RefObject<HTMLTextAreaElement | null>
  draft: string
  onDraftChange: (value: string) => void
  onPublish: (e: FormEvent, payload: SocialPublishPayload, reset: () => void) => void
  onTabChange: (tab: SocialTab) => void
  onToggleFollow: (handle: string) => void
  onToggleAction: (id: string, action: 'liked' | 'reposted' | 'saved') => void
  onSubmitReply: (e: FormEvent, id: string, payload: ReplySubmitPayload, reset: () => void) => void
  onEditPost?: (postId: string, content: string) => Promise<void>
  onDeletePost: (postId: string) => void
  onDeleteReply: (postId: string, replyId: string) => void
  onSaveSticker: (stickerId: string) => void
  onShare: (id: string) => void
  onPromoteToWiki?: (postId: string) => void
  focusedPostId?: string
  onClearFocusedPost?: () => void
  onNotify?: (message: string) => void
  isDev?: boolean
  onDevDeletePost?: (postId: string) => void
  onDevDeleteReply?: (postId: string, replyId: string) => void
  onReportPost?: (postId: string) => void
  onReportReply?: (replyId: string) => void
  readOnly?: boolean
  onRequireAuth?: () => void
}

export function SocialFeed({
  currentUser,
  onOpenProfile,
  currentUsername,
  posts,
  activities = [],
  socialTab,
  followedHandles,
  composerRef,
  draft,
  onDraftChange,
  onPublish,
  onTabChange,
  onToggleFollow,
  onToggleAction,
  onSubmitReply,
  onEditPost,
  onDeletePost,
  onDeleteReply,
  onSaveSticker,
  onShare,
  onPromoteToWiki,
  focusedPostId,
  onClearFocusedPost,
  onNotify,
  isDev = false,
  onDevDeletePost,
  onDevDeleteReply,
  onReportPost,
  onReportReply,
  readOnly = false,
  onRequireAuth,
}: SocialFeedProps) {
  const [replyForId, setReplyForId] = useState<string | null>(null)
  const [replyTarget, setReplyTarget] = useState<{ id: string; handle: string } | null>(null)
  const [replyDraft, setReplyDraft] = useState('')
  const [activeTagFilter, setActiveTagFilter] = useState<string | null>(null)
  const [mobileActivityOpen, setMobileActivityOpen] = useState(false)
  const [mobileNavHidden, setMobileNavHidden] = useState(false)
  const tabsContainerRef = useRef<HTMLDivElement | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const lastScrollTopRef = useRef(0)
  const scrollDirectionRef = useRef<'up' | 'down' | null>(null)
  const directionStartTopRef = useRef(0)
  const dragStartXRef = useRef<number | null>(null)
  const feedSwipeStartRef = useRef<{ x: number; y: number } | null>(null)

  const handleFeedTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('button, a, input, textarea, [contenteditable="true"], .social-feed-tabs')) {
      feedSwipeStartRef.current = null
      return
    }
    const touch = event.touches[0]
    feedSwipeStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null
  }

  const handleFeedTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const start = feedSwipeStartRef.current
    feedSwipeStartRef.current = null
    const touch = event.changedTouches[0]
    if (!start || !touch) return

    const deltaX = touch.clientX - start.x
    const deltaY = touch.clientY - start.y
    if (Math.abs(deltaX) < 68 || Math.abs(deltaX) < Math.abs(deltaY) * 1.25) return

    const availableTabs = readOnly
      ? tabs.filter((tab) => tab.id === 'for-you' || tab.id === 'latest')
      : tabs
    const currentIndex = availableTabs.findIndex((tab) => tab.id === socialTab)
    const nextIndex = currentIndex + (deltaX < 0 ? 1 : -1)
    if (nextIndex >= 0 && nextIndex < availableTabs.length) {
      onTabChange(availableTabs[nextIndex].id)
    }
  }

  const handleFeedScroll = () => {
    const nextTop = scrollContainerRef.current?.scrollTop ?? 0
    const previousTop = lastScrollTopRef.current
    const direction = nextTop > previousTop ? 'down' : nextTop < previousTop ? 'up' : null

    if (nextTop < 24) {
      setMobileNavHidden(false)
      scrollDirectionRef.current = null
      directionStartTopRef.current = nextTop
    } else if (direction) {
      if (scrollDirectionRef.current !== direction) {
        scrollDirectionRef.current = direction
        directionStartTopRef.current = previousTop
      }

      const distanceInDirection = Math.abs(nextTop - directionStartTopRef.current)
      if (direction === 'down' && distanceInDirection >= 18) {
        setMobileNavHidden(true)
      } else if (direction === 'up' && distanceInDirection >= 12) {
        setMobileNavHidden(false)
      }
    }

    lastScrollTopRef.current = nextTop
  }

  useEffect(() => {
    const container = tabsContainerRef.current
    const activeTab = container?.querySelector<HTMLButtonElement>('button[aria-selected="true"]')
    if (!container || !activeTab) return

    const targetLeft = activeTab.offsetLeft - (container.clientWidth - activeTab.offsetWidth) / 2
    container.scrollTo({ left: targetLeft, behavior: 'smooth' })
  }, [socialTab])

  const hashtags = useMemo(() => extractHashtags(posts), [posts])

  const mentionCandidates = useMemo<MentionCandidate[]>(() => {
    const map = new Map<string, MentionCandidate>()
    for (const post of posts) {
      if (post.handle && post.handle !== currentUsername) {
        map.set(post.handle.toLowerCase(), {
          username: post.handle,
          displayName: post.author,
        })
      }
      for (const reply of post.replies) {
        if (reply.handle && reply.handle !== currentUsername) {
          map.set(reply.handle.toLowerCase(), {
            username: reply.handle,
            displayName: reply.author,
          })
        }
      }
    }
    return Array.from(map.values())
  }, [posts, currentUsername])

  const visiblePosts = useMemo(() => {
    if (focusedPostId) return posts.filter((post) => post.id === focusedPostId)
    let list = posts
    if (socialTab === 'following') {
      list = posts.filter((post) => followedHandles.includes(post.handle))
    } else if (socialTab === 'saved') {
      list = posts.filter((post) => post.saved)
    } else if (socialTab === 'latest') {
      list = posts.toSorted((a, b) => b.createdAt - a.createdAt)
    }

    if (!activeTagFilter) return list
    const needle = activeTagFilter.toLowerCase()
    if (needle.startsWith('#')) {
      const re = new RegExp(`(^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_])`, 'i')
      return list.filter(
        (post) => re.test(post.text) || post.replies.some((r) => re.test(r.text)),
      )
    }
    const handleNeedle = needle.slice(1)
    const mentionRe = new RegExp(`(^|\\s)@${handleNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-zA-Z0-9_])`, 'i')
    return list.filter(
      (post) =>
        post.handle.toLowerCase() === handleNeedle ||
        mentionRe.test(post.text) ||
        post.replies.some(
          (r) => r.handle.toLowerCase() === handleNeedle || mentionRe.test(r.text),
        ),
    )
  }, [posts, socialTab, followedHandles, focusedPostId, activeTagFilter])

  const handleToggleReplyForm = (
    id: string,
    target: { id: string; handle: string } | null = null,
  ) => {
    if (replyForId === id && (target?.id ?? null) === (replyTarget?.id ?? null)) {
      setReplyForId(null)
      setReplyTarget(null)
      setReplyDraft('')
      return
    }
    setReplyForId(id)
    setReplyTarget(target)
    setReplyDraft(`@${target?.handle ?? posts.find((post) => post.id === id)?.handle ?? ''} `)
  }

  const handleSubmitReply = (
    e: FormEvent,
    id: string,
    payload: SocialReplyPayload,
    resetMedia: () => void,
  ) => {
    e.preventDefault()
    if (!payload.text && !payload.mediaUrl && !payload.sticker) return
    onSubmitReply(e, id, payload, () => {
      resetMedia()
      setReplyDraft('')
      setReplyForId(null)
      setReplyTarget(null)
    })
  }

  return (
    <div
      className="social-layout"
      ref={scrollContainerRef}
      onScroll={handleFeedScroll}
      onTouchStart={handleFeedTouchStart}
      onTouchEnd={handleFeedTouchEnd}
      data-mobile-nav-hidden={mobileNavHidden ? 'true' : 'false'}
      data-reply-open={replyForId ? 'true' : 'false'}
    >
      {mobileNavHidden && !focusedPostId && (
        <button
          type="button"
          className="social-nav-edge-handle"
          aria-label="Show bottom navigation"
          onClick={() => setMobileNavHidden(false)}
          onPointerDown={(event) => {
            dragStartXRef.current = event.clientX
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerUp={(event) => {
            if (
              dragStartXRef.current !== null &&
              event.clientX - dragStartXRef.current > 24
            ) {
              setMobileNavHidden(false)
            }
            dragStartXRef.current = null
          }}
        >
          <span />
        </button>
      )}
      <div className="social-feed-column">
        {focusedPostId && (
          <div className="social-heading social-heading--focused">
            <button type="button" onClick={onClearFocusedPost}>Back to Threads</button>
          </div>
        )}

        {!focusedPostId && <div className="social-feed-tabs" ref={tabsContainerRef} role="tablist" aria-label="Timeline filter">
          {(readOnly ? tabs.filter((t) => t.id === 'for-you' || t.id === 'latest') : tabs).map((tab) => (
            <button
              type="button"
              role="tab"
              aria-selected={socialTab === tab.id}
              key={tab.id}
              className={socialTab === tab.id ? 'active' : ''}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>}

        {!focusedPostId && !readOnly && (
          <div className="social-mobile-activity" data-mobile-nav-hidden={mobileNavHidden ? 'true' : 'false'}>
            <button
              type="button"
              className="social-mobile-activity-toggle"
              aria-expanded={mobileActivityOpen}
              onClick={() => setMobileActivityOpen((open) => !open)}
            >
              <span className="social-mobile-activity-dot" aria-hidden="true" />
              Your activity
              {activities.length > 0 && <span className="social-mobile-activity-count">{activities.length}</span>}
            </button>
            {mobileActivityOpen && (
              <div className="social-mobile-activity-panel">
                <SocialAside activities={activities} onFocusComposer={() => composerRef.current?.focus()} />
              </div>
            )}
          </div>
        )}

        {!focusedPostId && <div className="social-feed-tabs" ref={tabsContainerRef} role="tablist" aria-label="Timeline filter">
          {(readOnly ? tabs.filter((t) => t.id === 'for-you' || t.id === 'latest') : tabs).map((tab) => (
            <button
              type="button"
              role="tab"
              aria-selected={socialTab === tab.id}
              key={tab.id}
              className={socialTab === tab.id ? 'active' : ''}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>}

        {!focusedPostId && !readOnly && <SocialComposer
          currentUser={currentUser}
          inputRef={composerRef}
          draft={replyForId ? replyDraft : draft}
          onChange={replyForId ? setReplyDraft : onDraftChange}
          onSubmit={onPublish}
          onSubmitReply={handleSubmitReply}
          replyMode={replyForId ? {
            postId: replyForId,
            parentReplyId: replyTarget?.id ?? null,
            handle: replyTarget?.handle ?? posts.find((post) => post.id === replyForId)?.handle ?? '',
          } : undefined}
          onNotify={onNotify}
          mentionCandidates={mentionCandidates}
          hashtags={hashtags}
          canPublish
        />}

        {!focusedPostId && readOnly && (
          <div className="social-tag-filter-bar" role="region" aria-label="Public read-only notice">
            <span>Public Threads (Read-Only)</span>
            {onRequireAuth && (
              <button type="button" onClick={onRequireAuth}>
                Sign in to post
              </button>
            )}
          </div>
        )}



        {activeTagFilter && (
          <div className="social-tag-filter-bar">
            <span>
              Filter: <strong>{activeTagFilter}</strong>
            </span>
            <button type="button" onClick={() => setActiveTagFilter(null)}>
              Clear filter
            </button>
          </div>
        )}

        <div className="social-post-list" key={socialTab}>
          {visiblePosts.map((post) => (
            <SocialPostCard
              key={post.id}
              currentUser={currentUser}
              onOpenProfile={onOpenProfile}
              currentUsername={currentUsername}
              post={post}
              isFollowed={followedHandles.includes(post.handle)}
              isReplying={replyForId === post.id}
              replyDraft={replyDraft}
              replyTarget={replyForId === post.id ? replyTarget : null}
              mentionCandidates={mentionCandidates}
              hashtags={hashtags}
              onTagClick={(tag) => setActiveTagFilter(tag)}
              onToggleFollow={onToggleFollow}
              onToggleAction={onToggleAction}
              onToggleReplyForm={handleToggleReplyForm}
              onReplyDraftChange={setReplyDraft}
              onSubmitReply={handleSubmitReply}
              onEditPost={onEditPost}
              onDeletePost={onDeletePost}
              onDeleteReply={onDeleteReply}
              onSaveSticker={onSaveSticker}
              onShare={onShare}
              onPromoteToWiki={onPromoteToWiki}
              onNotify={onNotify}
              isDev={isDev}
              onDevDeletePost={onDevDeletePost}
              onDevDeleteReply={onDevDeleteReply}
              onReportPost={onReportPost}
              onReportReply={onReportReply}
              readOnly={readOnly}
              onRequireAuth={onRequireAuth}
            />
          ))}

          {visiblePosts.length === 0 && (
            <div className="social-empty">
              <span aria-hidden="true">◎</span>
              <strong>
                {socialTab === 'following'
                  ? 'Your Following feed is quiet.'
                  : socialTab === 'saved'
                    ? 'No saved posts yet.'
                    : focusedPostId
                      ? 'This shared post is unavailable.'
                      : 'Nothing here yet.'}
              </strong>
              <p>
                {socialTab === 'following'
                  ? 'Follow a few people to bring their conversations into this feed.'
                  : socialTab === 'saved'
                    ? 'Save posts you want to come back to.'
                    : focusedPostId
                      ? 'The post may have been deleted or you may not have access to it.'
                      : 'Be the first to start a conversation. Your posts will appear here.'}
              </p>
              <button type="button" onClick={() => onTabChange('for-you')}>
                Explore the timeline
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
