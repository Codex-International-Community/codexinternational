import { useEffect, useState, type FormEvent } from 'react'
import { fetchPublicUserProfile } from '../../api/auth'
import { createRadarQuestion, getMySkills, listRadarQuestions, solveRadarQuestion, updateMySkills, type RadarQuestion, type UserSkillTag } from '../../api/moat'
import { Icon } from './Icon'

interface SkillsRadarPanelProps {
  currentUserId: string
  isDev?: boolean
  onNotify?: (message: string) => void
}

function splitTags(raw: string): string[] {
  return [...new Set(raw.split(/[\n,]/).map((item) => item.trim().replace(/^#/, '').toLowerCase()).filter(Boolean))]
    .slice(0, 24)
}

export function SkillsRadarPanel({ currentUserId, isDev = false, onNotify }: SkillsRadarPanelProps) {
  const [skills, setSkills] = useState<UserSkillTag[]>([])
  const [questions, setQuestions] = useState<RadarQuestion[]>([])
  const [matchedProfiles, setMatchedProfiles] = useState<Record<string, { username: string; displayName: string }>>({})
  const [skillDraft, setSkillDraft] = useState('')
  const [optIn, setOptIn] = useState(true)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [questionTags, setQuestionTags] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const hydrateMatches = async (rows: RadarQuestion[]) => {
    const ids = [...new Set(rows.flatMap((question) => question.matched_user_ids))]
    const profiles = await Promise.all(ids.map(async (id) => {
      try {
        const profile = await fetchPublicUserProfile(id)
        return [id, { username: profile.username, displayName: profile.display_name || profile.username }] as const
      } catch {
        return null
      }
    }))
    setMatchedProfiles((previous) => {
      const next = { ...previous }
      for (const profile of profiles) {
        if (profile) next[profile[0]] = profile[1]
      }
      return next
    })
  }

  const refresh = async () => {
    setError('')
    const [nextSkills, nextQuestions] = await Promise.all([
      getMySkills(),
      listRadarQuestions({ status: 'OPEN' }),
    ])
    setSkills(nextSkills)
    setSkillDraft(nextSkills.map((item) => item.tag).join(', '))
    setOptIn(nextSkills.length ? nextSkills.every((item) => item.opt_in) : true)
    setQuestions(nextQuestions)
    await hydrateMatches(nextQuestions)
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    Promise.all([getMySkills(), listRadarQuestions({ status: 'OPEN' })])
      .then(([nextSkills, nextQuestions]) => {
        if (cancelled) return
        setSkills(nextSkills)
        setSkillDraft(nextSkills.map((item) => item.tag).join(', '))
        setOptIn(nextSkills.length ? nextSkills.every((item) => item.opt_in) : true)
        setQuestions(nextQuestions)
        void hydrateMatches(nextQuestions)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load Help Radar.')
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const saveSkills = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await updateMySkills({ tags: splitTags(skillDraft), opt_in: optIn })
      setSkills(next)
      setSkillDraft(next.map((item) => item.tag).join(', '))
      onNotify?.('Skills saved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save skills.')
    } finally {
      setBusy(false)
    }
  }

  const submitQuestion = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !title.trim() || !body.trim()) return
    setBusy(true)
    setError('')
    try {
      const created = await createRadarQuestion({
        title: title.trim(),
        body: body.trim(),
        tags: splitTags(questionTags),
      })
      setQuestions((previous) => [created, ...previous.filter((item) => item.id !== created.id)])
      setTitle('')
      setBody('')
      setQuestionTags('')
      onNotify?.('Question sent to Help Radar.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create question.')
    } finally {
      setBusy(false)
    }
  }

  const markSolved = async (question: RadarQuestion, solverUserId?: string) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await solveRadarQuestion(question.id, solverUserId ? { solver_user_id: solverUserId } : {})
      setQuestions((previous) => previous.filter((item) => item.id !== question.id))
      onNotify?.('Question marked as solved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not mark this question as solved.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="skills-radar-panel">
      <section className="settings-block">
        <h3>Your skills</h3>
        <p className="skills-radar-description">Share the technologies you know. Members asking related questions can discover you when you opt in.</p>
        <form className="settings-panel skills-radar-form" onSubmit={saveSkills}>
          <label className="skills-radar-field">
            <span className="settings-row-label">Skill tags</span>
            <textarea value={skillDraft} onChange={(event) => setSkillDraft(event.target.value)} rows={3} placeholder="rust, react, postgresql, linux" />
            <small>Separate tags with commas. Up to 24 skills.</small>
          </label>
          <label className="skills-radar-toggle">
            <input type="checkbox" checked={optIn} onChange={(event) => setOptIn(event.target.checked)} />
            <span><strong>Appear in Help Radar matches</strong><small>Turn this off to keep your skills private from matching.</small></span>
          </label>
          <button type="submit" className="setting-action" disabled={busy}>{busy ? 'Saving…' : 'Save skills'}</button>
          {skills.length > 0 && <div className="skills-radar-tags">{skills.map((item) => <span key={item.tag}>#{item.tag} · {item.score}</span>)}</div>}
        </form>
      </section>

      <section className="settings-block">
        <h3>Ask the community</h3>
        <p className="skills-radar-description">Create a focused technical question. Help Radar will match up to five opted-in members using your tags.</p>
        <form className="settings-panel skills-radar-form" onSubmit={submitQuestion}>
          <label className="skills-radar-field"><span className="settings-row-label">Question title</span><input maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="How should I structure a Rust WebSocket gateway?" required /></label>
          <label className="skills-radar-field"><span className="settings-row-label">Details</span><textarea maxLength={4000} rows={4} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Describe what you are building, what you tried, and where you are stuck…" required /></label>
          <label className="skills-radar-field"><span className="settings-row-label">Relevant tags</span><input value={questionTags} onChange={(event) => setQuestionTags(event.target.value)} placeholder="rust, websocket, axum" /></label>
          <button type="submit" className="setting-action" disabled={busy || !title.trim() || !body.trim()}>Publish question</button>
        </form>
      </section>

      <section className="settings-block">
        <div className="skills-radar-heading"><h3>Open Help Radar questions</h3><button type="button" onClick={() => void refresh().catch((err: unknown) => setError(err instanceof Error ? err.message : 'Refresh failed.'))} aria-label="Refresh Help Radar"><Icon name="sparkles" size={14} /></button></div>
        {loading ? <div className="skills-radar-empty">Loading questions…</div> : questions.length === 0 ? <div className="skills-radar-empty">No open questions right now.</div> : (
          <div className="skills-radar-questions">
            {questions.map((question) => (
              <article className="skills-radar-question" key={question.id}>
                <div className="skills-radar-question-meta"><span>{question.status}</span><span>{question.matched_user_ids.length} matched members</span></div>
                <h4>{question.title}</h4>
                <p>{question.body}</p>
                <div className="skills-radar-tags">{question.tags.map((item) => <span key={item}>#{item}</span>)}</div>
                {question.matched_user_ids.length > 0 && (
                  <div className="skills-radar-matches">
                    <strong>Suggested experts</strong>
                    {question.matched_user_ids.map((userId) => {
                      const profile = matchedProfiles[userId]
                      return profile
                        ? <a key={userId} href={`/u/${encodeURIComponent(profile.username)}`}>{profile.displayName} · @{profile.username}</a>
                        : <span key={userId}>Member {userId.slice(0, 8)}</span>
                    })}
                  </div>
                )}
                {(question.author_id === currentUserId || isDev) && (
                  <div className="skills-radar-solve-actions">
                    <button type="button" className="setting-action" onClick={() => void markSolved(question)} disabled={busy}>Mark solved</button>
                    {question.matched_user_ids.filter((userId) => Boolean(matchedProfiles[userId])).map((userId) => (
                      <button type="button" className="setting-action" key={userId} onClick={() => void markSolved(question, userId)} disabled={busy}>
                        Credit {matchedProfiles[userId].displayName}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
      {error && <p className="skills-radar-error" role="alert">{error}</p>}
    </div>
  )
}
