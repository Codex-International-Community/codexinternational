import type { SocialActivityItem } from '../../api/social'

interface SocialAsideProps {
  followedHandles?: string[]
  activities?: SocialActivityItem[]
  onFocusComposer: () => void
  onToggleFollow?: (handle: string) => void
  onSelectTopic?: (topic: string) => void
}

export function SocialAside({ activities = [] }: SocialAsideProps) {
  const describeKind = (kind: string) => {
    if (kind === 'reply') return 'replied to your post'
    if (kind === 'reply_to_reply') return 'replied to your comment'
    if (kind === 'like') return 'liked your post'
    if (kind === 'repost') return 'reposted your post'
    return 'interacted with your post'
  }

  return (
    <aside className="social-right-panel">
      <section className="social-aside-section">
        <div className="social-aside-heading">
          <strong>Your activity</strong>
        </div>
        {activities.length > 0 ? (
          <div className="social-activity-list">
            {activities.map((item) => (
              <button
                type="button"
                key={item.id}
                className="social-activity-item"
                onClick={() => {
                  document.getElementById(`post-${item.postId}`)?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'center',
                  })
                }}
              >
                <div className="social-activity-meta">
                  <strong>{item.actorName}</strong>
                  <span>@{item.actorHandle}</span>
                  <time>{item.time}</time>
                </div>
                <small>
                  {describeKind(item.kind)}
                  {item.sticker?.kind === 'gif' ? ' · sent a GIF' : item.sticker ? ' · sent a sticker' : item.media ? ' · sent media' : ''}
                </small>
                {item.sticker?.mediaUrl ? (
                  <img className="social-activity-media" src={item.sticker.mediaUrl} alt={item.sticker.label || item.sticker.kind} loading="lazy" />
                ) : item.media ? (
                  /\.(mp4|webm|mov|m4v|ogg)(?:$|[?#])/i.test(item.media) ? (
                    <video className="social-activity-media" src={item.media} aria-label={item.mediaAlt || 'Activity video'} controls muted playsInline preload="metadata" />
                  ) : (
                    <img className="social-activity-media" src={item.media} alt={item.mediaAlt || 'Activity photo'} loading="lazy" />
                  )
                ) : null}
                {item.preview && !/^(?:[0-9a-f]{8}-[0-9a-f-]{20,}|[a-z0-9_-]{28,})$/i.test(item.preview.trim()) && (
                  <p>{item.preview}</p>
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="social-empty">
            <strong>No activity yet</strong>
            <p>New replies and activity will appear here as you interact with posts.</p>
          </div>
        )}
      </section>
    </aside>
  )
}
