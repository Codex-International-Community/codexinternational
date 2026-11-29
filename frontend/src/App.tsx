import { useEffect, useState } from 'react'
import './styles/adaptive.css'
import {
  completeOAuthCallback,
  fetchMe,
  logoutSession,
  type OAuthProvider,
} from './api/auth'
import { ApiError, getSession, setSession, subscribeSession, type AuthSession } from './api/client'
import { useViewport } from './hooks/useViewport'
import { useDelayedLoading } from './hooks/useDelayedLoading'
import { Landing } from './pages/Landing'
import { PublicThreadsPage } from './pages/PublicThreadsPage'
import { WorkspacePage } from './pages/WorkspacePage'
import codexLogo from './assets/codex-logo.jpg'

export default function App() {
  const viewport = useViewport()
  const [session, setLocalSession] = useState<AuthSession | null>(() => getSession())
  const [publicThreadsRoute, setPublicThreadsRoute] = useState<{
    active: boolean
    postId?: string
  }>(() => {
    if (typeof window === 'undefined') return { active: false }
    const match = window.location.pathname.match(/^\/threads(?:\/([^/]+))?\/?$/)
    return match
      ? { active: true, postId: match[1] ? decodeURIComponent(match[1]) : undefined }
      : { active: false }
  })
  const [bootstrapping, setBootstrapping] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return /^\/auth\/callback\/(github|google)\/?$/.test(window.location.pathname)
  })
  const [verifyingSession, setVerifyingSession] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const hasCallback = /^\/auth\/callback\/(github|google)\/?$/.test(window.location.pathname)
    return !hasCallback && Boolean(getSession())
  })
  const showBootLoader = useDelayedLoading(bootstrapping, 5000)
  const [authError, setAuthError] = useState('')

  useEffect(() => subscribeSession((next) => setLocalSession(next)), [])

  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false
      return Boolean(
        target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]'),
      )
    }

    // Stop Android's native long-press text selection menu outside editable controls.
    const preventTextSelection = (event: Event) => {
      if (!isEditable(event.target)) event.preventDefault()
    }
    // Capture selection attempts before nested components can handle them.
    document.addEventListener('selectstart', preventTextSelection, true)
    document.addEventListener('contextmenu', preventTextSelection, true)

    // Android WebView/Chrome can retain a native range even when user-select is disabled.
    // Clear only non-editable selections; preserve text selection inside form controls.
    const clearNonEditableSelection = () => {
      const selection = document.getSelection()
      if (!selection || selection.isCollapsed) return
      const anchor = selection.anchorNode
      const element = anchor instanceof Element ? anchor : anchor?.parentElement
      if (!element?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
        selection.removeAllRanges()
      }
    }
    document.addEventListener('selectionchange', clearNonEditableSelection)

    // The app uses internal scroll panels (the document itself is overflow-hidden),
    // so provide a pull-to-refresh gesture for whichever panel is touched at its top.
    let startY = 0
    let pullDistance = 0
    let activeScroller: HTMLElement | null = null
    let canRefresh = false

    const indicator = document.createElement('div')
    indicator.className = 'mobile-pull-refresh-indicator'
    indicator.textContent = '↓ Pull to refresh'
    indicator.setAttribute('aria-hidden', 'true')
    document.body.appendChild(indicator)

    const resetPull = () => {
      pullDistance = 0
      canRefresh = false
      activeScroller = null
      indicator.style.top = '-44px'
      indicator.textContent = '↓ Pull to refresh'
      indicator.classList.remove('is-ready')
    }

    const findScroller = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null
      let node: Element | null = target
      while (node && node !== document.body) {
        if (node instanceof HTMLElement) {
          const overflowY = window.getComputedStyle(node).overflowY
          if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
            return node
          }
        }
        node = node.parentElement
      }
      return null
    }

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || isEditable(event.target)) {
        resetPull()
        return
      }
      const touch = event.touches[0]
      startY = touch.clientY
      activeScroller = findScroller(event.target)
      canRefresh = Boolean(activeScroller && activeScroller.scrollTop <= 0)
      pullDistance = 0
    }

    const onTouchMove = (event: TouchEvent) => {
      if (!canRefresh || !activeScroller || event.touches.length !== 1 || activeScroller.scrollTop > 0) return
      const distance = event.touches[0].clientY - startY
      if (distance <= 0) {
        pullDistance = 0
        indicator.style.top = '-44px'
        return
      }
      pullDistance = Math.min(distance * 0.55, 76)
      if (pullDistance > 6) event.preventDefault()
      indicator.style.top = `${pullDistance - 44}px`
      if (pullDistance >= 58) {
        indicator.textContent = '↑ Release to refresh'
        indicator.classList.add('is-ready')
      } else {
        indicator.textContent = '↓ Pull to refresh'
        indicator.classList.remove('is-ready')
      }
    }

    const onTouchEnd = () => {
      const shouldRefresh = canRefresh && pullDistance >= 58
      resetPull()
      if (shouldRefresh) window.location.reload()
    }

    document.addEventListener('touchstart', onTouchStart, { passive: true })
    document.addEventListener('touchmove', onTouchMove, { passive: false })
    document.addEventListener('touchend', onTouchEnd, { passive: true })
    document.addEventListener('touchcancel', resetPull, { passive: true })

    return () => {
      document.removeEventListener('selectstart', preventTextSelection, true)
      document.removeEventListener('contextmenu', preventTextSelection, true)
      document.removeEventListener('selectionchange', clearNonEditableSelection)
      document.removeEventListener('touchstart', onTouchStart)
      document.removeEventListener('touchmove', onTouchMove)
      document.removeEventListener('touchend', onTouchEnd)
      document.removeEventListener('touchcancel', resetPull)
      indicator.remove()
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    async function bootstrap() {
      const match = window.location.pathname.match(/^\/auth\/callback\/(github|google)\/?$/)
      if (match) {
        const provider = match[1] as OAuthProvider
        const params = new URLSearchParams(window.location.search)
        const code = params.get('code') ?? ''
        const state = params.get('state') ?? ''
        window.history.replaceState({}, '', '/')
        if (code && state) {
          try {
            const next = await completeOAuthCallback(provider, code, state)
            if (!cancelled) {
              setLocalSession(next)
              setAuthError('')
            }
          } catch (err) {
            if (!cancelled) {
              setSession(null)
              setAuthError(err instanceof Error ? err.message : 'OAuth login failed')
            }
          }
        }
        if (!cancelled) setBootstrapping(false)
        return
      }

      if (getSession()) {
        try {
          await fetchMe()
          if (!cancelled) setAuthError('')
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            setSession(null)
            if (!cancelled) setAuthError('Your session has expired. Sign in again.')
          } else if (!cancelled) {
            setAuthError(
              "We couldn't verify your session because the backend is unavailable. Your current tab session is still open.",
            )
          }
        }
      }
      if (!cancelled) {
        setBootstrapping(false)
        setVerifyingSession(false)
      }
    }

    if (bootstrapping || verifyingSession) {
      void bootstrap()
    }
    return () => {
      cancelled = true
    }
  }, [bootstrapping, verifyingSession])

  if (bootstrapping) {
    if (!showBootLoader) {
      return <div className="app-boot-screen" role="status" aria-live="polite" aria-busy="true" />
    }
    return (
      <div className="app-boot-screen" role="status" aria-live="polite">
        <img className="landing-brand-mark" src={codexLogo} alt="Codex International" width={64} height={64} />
        <span className="app-boot-spinner" aria-hidden="true" />
        <strong>Restoring your session</strong>
        <p>Checking your connection to Codex.</p>
      </div>
    )
  }

  if (!session) {
    if (publicThreadsRoute.active) {
      return (
        <PublicThreadsPage
          focusedPostId={publicThreadsRoute.postId}
          onSelectPost={(postId) => {
            const nextUrl = postId ? `/threads/${encodeURIComponent(postId)}` : '/threads'
            window.history.pushState({}, '', nextUrl)
            setPublicThreadsRoute({ active: true, postId })
          }}
          onSignIn={() => {
            window.history.pushState({}, '', '/')
            setPublicThreadsRoute({ active: false })
          }}
        />
      )
    }

    return (
      <Landing
        initialError={authError}
        onBrowseThreads={() => {
          window.history.pushState({}, '', '/threads')
          setPublicThreadsRoute({ active: true })
        }}
        onAuthenticated={() => {
          setAuthError('')
          setLocalSession(getSession())
        }}
      />
    )
  }

  return (
    <WorkspacePage
      session={session}
      viewport={viewport}
      sessionWarning={authError}
      onRetrySessionCheck={() => {
        setAuthError('')
        setVerifyingSession(true)
      }}
      onDismissSessionWarning={() => setAuthError('')}
      onLogout={async () => {
        await logoutSession()
        setLocalSession(null)
      }}
    />
  )
}
