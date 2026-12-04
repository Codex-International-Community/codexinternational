import { useEffect, useState, type FormEvent } from 'react'
import codexLogo from '../assets/codex-logo.jpg'
import { builderBadgeMarkdown, builderBadgeUrl, getBuilderProfile, getWikiArticle, listPublicWiki, type BuilderProfile, type WikiArticle } from '../api/moat'
import { Icon } from '../components/common/Icon'
import { Toast } from '../components/common/Toast'
import '../styles/moat.css'

export type PublicMoatRoute =
  | { kind: 'wiki-list' }
  | { kind: 'wiki-detail'; value: string }
  | { kind: 'builder'; value: string }

interface PublicMoatPageProps {
  route: PublicMoatRoute
  onNavigate: (path: string) => void
  onSignIn: () => void
}

function dateLabel(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Recently published'
    : new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

export function parsePublicMoatRoute(pathname: string): PublicMoatRoute | null {
  const parts = pathname.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part) } catch { return part }
  })
  if (parts.length === 1 && parts[0] === 'wiki') return { kind: 'wiki-list' }
  if (parts.length === 2 && parts[0] === 'wiki' && parts[1]) return { kind: 'wiki-detail', value: parts[1] }
  if (parts.length === 2 && parts[0] === 'u' && parts[1]) return { kind: 'builder', value: parts[1] }
  return null
}

export function PublicMoatPage({ route, onNavigate, onSignIn }: PublicMoatPageProps) {
  const routeKey = route.kind === 'wiki-list' ? 'wiki-list' : `${route.kind}:${route.value}`
  const [articles, setArticles] = useState<WikiArticle[]>([])
  const [article, setArticle] = useState<WikiArticle | null>(null)
  const [builder, setBuilder] = useState<BuilderProfile | null>(null)
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setArticle(null)
    setBuilder(null)
    if (route.kind === 'wiki-list') {
      void listPublicWiki().then((rows) => {
        if (!cancelled) setArticles(rows)
      }).catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the knowledge wiki.')
      }).finally(() => {
        if (!cancelled) setLoading(false)
      })
    } else if (route.kind === 'wiki-detail') {
      void getWikiArticle(route.value).then((row) => {
        if (!cancelled) setArticle(row)
      }).catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load this article.')
      }).finally(() => {
        if (!cancelled) setLoading(false)
      })
    } else {
      void getBuilderProfile(route.value).then((profile) => {
        if (!cancelled) setBuilder(profile)
      }).catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load this builder profile.')
      }).finally(() => {
        if (!cancelled) setLoading(false)
      })
    }
    return () => { cancelled = true }
  }, [routeKey])

  const handleSearch = (event: FormEvent) => {
    event.preventDefault()
    setLoading(true)
    setError('')
    void listPublicWiki({ q: query, tag }).then(setArticles).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : 'Search failed.')
    }).finally(() => setLoading(false))
  }

  const copyBadge = async () => {
    if (!builder) return
    try {
      await navigator.clipboard.writeText(builderBadgeMarkdown(builder.username))
      setToast('GitHub badge Markdown copied.')
    } catch {
      setToast('Clipboard access is unavailable in this browser.')
    }
  }

  return (
    <main className="moat-public-shell">
      <header className="moat-public-header">
        <button type="button" className="moat-brand" onClick={() => onNavigate('/wiki')}>
          <img src={codexLogo} alt="" />
          <span>Codex International</span>
        </button>
        <nav>
          <button type="button" className={route.kind.startsWith('wiki') ? 'active' : ''} onClick={() => onNavigate('/wiki')}>Knowledge Wiki</button>
          <button type="button" onClick={() => onNavigate('/threads')}>Threads</button>
          <button type="button" onClick={onSignIn}>Open workspace <Icon name="arrow" size={14} /></button>
        </nav>
      </header>

      <div className="moat-public-content">
        {route.kind === 'wiki-list' && (
          <>
            <div className="moat-public-hero">
              <span className="eyebrow">COMMUNITY KNOWLEDGE</span>
              <h1>Knowledge that stays findable.</h1>
              <p>Practical answers from community discussions, collected into a searchable knowledge base.</p>
            </div>
            <form className="moat-wiki-search" onSubmit={handleSearch}>
              <label>
                <span className="visually-hidden">Search articles</span>
                <Icon name="search" size={17} />
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search questions, solutions, and topics…" />
              </label>
              <input value={tag} onChange={(event) => setTag(event.target.value)} placeholder="Filter by tag" aria-label="Filter by tag" />
              <button type="submit">Search</button>
            </form>
            {loading ? <div className="moat-state">Loading articles…</div> : error ? <div className="moat-state is-error">{error}</div> : articles.length === 0 ? (
              <div className="moat-state">No public articles found yet.</div>
            ) : (
              <div className="moat-wiki-grid">
                {articles.map((item) => (
                  <article className="moat-wiki-card" key={item.id}>
                    <div className="moat-card-meta"><span>{item.source_type === 'chat' ? 'From a channel' : 'From Threads'}</span><time>{dateLabel(item.created_at)}</time></div>
                    <button type="button" className="moat-wiki-title" onClick={() => onNavigate(`/wiki/${encodeURIComponent(item.slug)}`)}>{item.title}</button>
                    <p>{item.question_summary}</p>
                    <div className="moat-tags">{item.tags.map((value) => <span key={value}>#{value}</span>)}</div>
                    <div className="moat-card-footer"><span>{item.view_count.toLocaleString()} views</span><button type="button" onClick={() => onNavigate(`/wiki/${encodeURIComponent(item.slug)}`)}>Read article <Icon name="arrow" size={13} /></button></div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}

        {route.kind === 'wiki-detail' && (
          <section className="moat-article">
            <button type="button" className="moat-back-link" onClick={() => onNavigate('/wiki')}><Icon name="arrowLeft" size={14} /> All articles</button>
            {loading ? <div className="moat-state">Loading article…</div> : error ? <div className="moat-state is-error">{error}</div> : article && (
              <>
                <div className="moat-card-meta"><span>{article.source_type === 'chat' ? 'Community discussion' : 'Threads discussion'}</span><time>{dateLabel(article.created_at)}</time></div>
                <h1>{article.title}</h1>
                <section><span className="eyebrow">QUESTION</span><p>{article.question_summary}</p></section>
                <section><span className="eyebrow">SOLUTION</span><pre className="moat-markdown">{article.solution_markdown}</pre></section>
                <div className="moat-tags">{article.tags.map((value) => <span key={value}>#{value}</span>)}</div>
                <p className="moat-article-views">{article.view_count.toLocaleString()} views</p>
              </>
            )}
          </section>
        )}

        {route.kind === 'builder' && (
          <section className="moat-builder">
            {loading ? <div className="moat-state">Loading builder profile…</div> : error ? <div className="moat-state is-error">{error}</div> : builder && (
              <>
                <div className="moat-builder-head">
                  <div><span className="eyebrow">VERIFIED BUILDER PROFILE</span><h1>{builder.display_name}</h1><p>@{builder.username} · UID {builder.uid}</p></div>
                  <div className="moat-builder-level"><strong>LV {builder.global_level}</strong><span>{builder.global_xp.toLocaleString()} XP</span></div>
                </div>
                <p className="moat-builder-bio">{builder.bio || 'This builder has not added a bio yet.'}</p>
                <div className="moat-builder-stats">
                  <div><strong>{builder.approved_contributions.toLocaleString()}</strong><span>Approved contributions</span></div>
                  <div><strong>{builder.solved_wiki_count.toLocaleString()}</strong><span>Wiki solutions</span></div>
                  <div><strong>{builder.posts_count.toLocaleString()}</strong><span>Threads posts</span></div>
                </div>
                <section className="moat-builder-skills"><h2>Skills</h2>{builder.skills.length ? builder.skills.map((skill) => <span key={skill.tag}>#{skill.tag} · {skill.score}</span>) : <p>No public skills shared yet.</p>}</section>
                <div className="moat-builder-actions">
                  <button type="button" onClick={() => void copyBadge()}> <Icon name="copy" size={14} /> Copy GitHub badge Markdown</button>
                  <a href={builderBadgeUrl(builder.username)} target="_blank" rel="noreferrer">Preview SVG badge <Icon name="external" size={13} /></a>
                </div>
                <p className="moat-article-views">Joined {dateLabel(builder.joined_at)}</p>
              </>
            )}
          </section>
        )}
      </div>
      <footer className="moat-public-footer">Codex International · Community knowledge and builder profiles</footer>
      {toast && <Toast message={toast} onClose={() => setToast('')} />}
    </main>
  )
}
