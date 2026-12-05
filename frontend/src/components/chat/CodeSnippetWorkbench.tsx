import { useState, type FormEvent } from 'react'
import { createCodeSnippet, explainCodeSnippet, getCodeSnippet, type CodeSnippet } from '../../api/moat'
import { Icon } from '../common/Icon'

interface CodeSnippetWorkbenchProps {
  channelId: string
  onClose: () => void
  onNotify: (message: string) => void
}

const RUNNABLE_SNIPPET_LANGUAGES = ['javascript', 'js', 'html'] as const
type RunnableSnippetLanguage = (typeof RUNNABLE_SNIPPET_LANGUAGES)[number]

function isRunnableSnippetLanguage(language: string): language is RunnableSnippetLanguage {
  return (RUNNABLE_SNIPPET_LANGUAGES as readonly string[]).includes(language.toLowerCase())
}

function makeSandboxDocument(language: RunnableSnippetLanguage, source: string): string {
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'">'
  if (language === 'html') {
    return `<!doctype html><html><head><meta charset="utf-8">${csp}<style>body{font:14px system-ui;padding:14px;color:#171717}</style></head><body>${source}</body></html>`
  }
  const safeSource = JSON.stringify(source).replace(/</g, '\\u003c')
  return `<!doctype html><html><head><meta charset="utf-8">${csp}<style>body{margin:0;padding:12px;background:#101216;color:#e5e7eb;font:12px ui-monospace,monospace}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body><pre id="output">Running sandbox…</pre><script>const output=document.getElementById('output');const write=(...args)=>{output.textContent += args.map(value=>{try{return typeof value==='string'?value:JSON.stringify(value)}catch{return String(value)}}).join(' ')+'\\n'};console.log=write;console.info=write;console.warn=write;console.error=write;try{(new Function(${safeSource}))()}catch(error){write(error?.stack||error?.message||String(error))}</script></body></html>`
}

export function CodeSnippetWorkbench({ channelId, onClose, onNotify }: CodeSnippetWorkbenchProps) {
  const [title, setTitle] = useState('')
  const [language, setLanguage] = useState('javascript')
  const [code, setCode] = useState('')
  const [diff, setDiff] = useState('')
  const [snippetId, setSnippetId] = useState('')
  const [snippet, setSnippet] = useState<CodeSnippet | null>(null)
  const [explanation, setExplanation] = useState('')
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || (!code.trim() && !diff.trim())) return
    setBusy(true)
    setError('')
    setExplanation('')
    setPreview('')
    try {
      const created = await createCodeSnippet({
        channel_id: channelId,
        title: title.trim(),
        language,
        code,
        diff_patch: diff,
        is_public: false,
      })
      setSnippet(created)
      setSnippetId(created.id)
      onNotify('Code snippet saved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save code snippet.')
    } finally {
      setBusy(false)
    }
  }

  const handleLoad = async () => {
    if (!snippetId.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const loaded = await getCodeSnippet(snippetId.trim())
      setSnippet(loaded)
      setTitle(loaded.title)
      setLanguage(loaded.language)
      setCode(loaded.code)
      setDiff(loaded.diff_patch)
      setExplanation('')
      setPreview('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this snippet.')
    } finally {
      setBusy(false)
    }
  }

  const handleExplain = async () => {
    if (!snippet || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await explainCodeSnippet(snippet.id)
      setExplanation(result.explanation)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI explanation failed.')
    } finally {
      setBusy(false)
    }
  }

  const handleRun = () => {
    const normalized = snippet?.language.toLowerCase() ?? ''
    if (!snippet || !isRunnableSnippetLanguage(normalized)) return
    setPreview(makeSandboxDocument(normalized, snippet.code))
  }

  const diffLines = snippet?.diff_patch.split('\n') ?? []

  return (
    <div className="snippet-workbench-overlay" onClick={onClose}>
      <section className="snippet-workbench" role="dialog" aria-modal="true" aria-label="Code snippet workbench" onClick={(event) => event.stopPropagation()}>
        <header className="snippet-workbench-header">
          <div><span className="eyebrow">CODE WORKBENCH</span><h2>Code snippets &amp; diffs</h2><p>Save a focused code sample, review a patch, or ask AI to explain it.</p></div>
          <button type="button" onClick={onClose} aria-label="Close workbench"><Icon name="close" size={18} /></button>
        </header>
        <div className="snippet-load-row">
          <input value={snippetId} onChange={(event) => setSnippetId(event.target.value)} placeholder="Load snippet by ID" aria-label="Snippet ID" />
          <button type="button" onClick={() => void handleLoad()} disabled={busy || !snippetId.trim()}>Load snippet</button>
        </div>
        <form className="snippet-workbench-form" onSubmit={handleCreate}>
          <div className="snippet-form-row">
            <label>Title<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="What does this code solve?" /></label>
            <label>Language<select value={language} onChange={(event) => setLanguage(event.target.value)}><option value="javascript">JavaScript</option><option value="typescript">TypeScript</option><option value="html">HTML</option><option value="rust">Rust</option><option value="python">Python</option><option value="sql">SQL</option></select></label>
          </div>
          <label>Code<textarea rows={7} value={code} onChange={(event) => setCode(event.target.value)} spellCheck={false} placeholder="Paste a code sample…" /></label>
          <label>Unified diff<textarea rows={5} value={diff} onChange={(event) => setDiff(event.target.value)} spellCheck={false} placeholder="Paste a unified diff (optional)…" /></label>
          <div className="snippet-workbench-actions"><button type="submit" disabled={busy || (!code.trim() && !diff.trim())}>{busy ? 'Saving…' : 'Save snippet'}</button>{snippet && <span>Saved ID: <code>{snippet.id}</code></span>}</div>
        </form>
        {error && <p className="snippet-error" role="alert">{error}</p>}
        {snippet && (
          <div className="snippet-result">
            <div className="snippet-result-heading"><div><strong>{snippet.title || 'Untitled snippet'}</strong><span>{snippet.language} · {snippet.is_public ? 'Public' : 'Private'}</span></div><div className="snippet-result-actions"><button type="button" onClick={() => void handleExplain()} disabled={busy}>Explain with AI</button><button type="button" onClick={handleRun} disabled={!isRunnableSnippetLanguage(snippet.language)}>Run sandbox</button></div></div>
            {diffLines.length > 0 && snippet.diff_patch && (
              <div className="snippet-diff" aria-label="Inline diff">
                {diffLines.map((line, index) => <div className={line.startsWith('+') && !line.startsWith('+++') ? 'added' : line.startsWith('-') && !line.startsWith('---') ? 'removed' : ''} key={index}>{line || ' '}</div>)}
              </div>
            )}
            {preview && <div className="snippet-preview"><div className="snippet-preview-label">Sandbox preview · isolated iframe</div><iframe title="Sandboxed code preview" sandbox="allow-scripts" srcDoc={preview} /></div>}
            {explanation && <section className="snippet-explanation"><strong>AI explanation</strong><pre>{explanation}</pre></section>}
          </div>
        )}
      </section>
    </div>
  )
}
