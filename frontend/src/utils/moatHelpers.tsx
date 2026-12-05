import type { ReactNode } from 'react'

export function splitTags(input: string): string[] {
  return [...new Set(
    input
      .split(/[,\s]+/)
      .map((tag) => tag.trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean),
  )]
}

export function canModerateCommunity(
  isDev: boolean,
  profile?: { isOwner?: boolean; role?: string } | null,
): boolean {
  return isDev || Boolean(profile?.isOwner) || /admin|moderator|superadmin/i.test(profile?.role ?? '')
}

const CODE_TOKEN_RE = /(\/\/.*$|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|async|await|import|export|from|type|interface|class|new|try|catch|throw|pub|fn|struct|impl|match|def|SELECT|FROM|WHERE)\b)/gm

function highlightCode(code: string): ReactNode[] {
  const parts: ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0
  CODE_TOKEN_RE.lastIndex = 0
  while ((match = CODE_TOKEN_RE.exec(code)) !== null) {
    if (match.index > lastIndex) parts.push(code.slice(lastIndex, match.index))
    const token = match[0]
    const cls = token.startsWith('//') || token.startsWith('/*')
      ? 'chat-ai-code-com'
      : token.startsWith("'") || token.startsWith('"') || token.startsWith('`')
        ? 'chat-ai-code-str'
        : 'chat-ai-code-kw'
    parts.push(<span key={key++} className={cls}>{token}</span>)
    lastIndex = match.index + token.length
  }
  if (lastIndex < code.length) parts.push(code.slice(lastIndex))
  return parts
}

function renderInline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean).map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>
    return part
  })
}

export function renderMarkdownWithHighlight(markdown: string): ReactNode[] {
  const blocks = markdown.split(/(```[\s\S]*?```)/g)
  const nodes: ReactNode[] = []
  blocks.forEach((block, blockIdx) => {
    if (block.startsWith('```') && block.endsWith('```')) {
      const inner = block.slice(3, -3).replace(/^[a-z0-9_-]*\r?\n/i, '')
      nodes.push(<pre key={blockIdx}><code>{highlightCode(inner)}</code></pre>)
      return
    }
    const lines = block.split(/\r?\n/)
    const listItems: ReactNode[] = []
    const flushList = (key: string) => {
      if (listItems.length > 0) {
        nodes.push(<ul key={key}>{listItems.splice(0)}</ul>)
      }
    }
    lines.forEach((line, lineIdx) => {
      const trimmed = line.trim()
      if (!trimmed) {
        flushList(`ul-${blockIdx}-${lineIdx}`)
        return
      }
      if (/^[-*]\s+/.test(trimmed)) {
        listItems.push(<li key={lineIdx}>{renderInline(trimmed.replace(/^[-*]\s+/, ''))}</li>)
        return
      }
      flushList(`ul-${blockIdx}-${lineIdx}`)
      if (/^#{1,3}\s+/.test(trimmed)) {
        nodes.push(<p key={`${blockIdx}-${lineIdx}`}><strong>{renderInline(trimmed.replace(/^#{1,3}\s+/, ''))}</strong></p>)
      } else {
        nodes.push(<p key={`${blockIdx}-${lineIdx}`}>{renderInline(line)}</p>)
      }
    })
    flushList(`ul-${blockIdx}-end`)
  })
  return nodes
}
