import hljs from 'highlight.js/lib/common'
import { escapeHtml } from './format'

export interface HighlightedCode {
  lines: string[]
  language: string
  supported: boolean
}

/**
 * 将代码按行高亮为可拼接的 HTML 片段。
 * highlight.js 的跨行 token 会产生跨行的 <span>，这里在每行结束处闭合并在下一行重新打开，保证按行渲染时标签平衡。
 */
export function highlightToLines(code: string, language?: string): HighlightedCode {
  const lang = (language || '').toLowerCase()
  const supported = !!lang && !!hljs.getLanguage(lang)
  const source = code.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!supported) {
    return { lines: source.split('\n').map((line) => escapeHtml(line)), language: lang || 'plaintext', supported: false }
  }
  let html: string
  try {
    html = hljs.highlight(source, { language: lang, ignoreIllegals: true }).value
  } catch {
    return { lines: source.split('\n').map((line) => escapeHtml(line)), language: lang, supported: false }
  }
  const lines: string[] = []
  const stack: string[] = []
  let current = ''

  const closeAll = () => {
    let closing = ''
    for (let i = stack.length - 1; i >= 0; i--) closing += '</span>'
    return closing
  }
  const openAll = () => stack.map((attrs) => `<span${attrs}>`).join('')

  const flushLine = () => {
    lines.push(current + closeAll())
    current = openAll()
  }

  // 将 highlight 结果拆成 标签 / 文本 片段
  const tokenRe = /(<span[^>]*>)|(<\/span>)|([^<]+)|(<)/g
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(html)) !== null) {
    if (match[1]) {
      const attrs = match[1].slice(5, -1)
      stack.push(attrs)
      current += match[1]
    } else if (match[2]) {
      stack.pop()
      current += '</span>'
    } else if (match[3] !== undefined) {
      const text = match[3]
      const parts = text.split('\n')
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) flushLine()
        current += parts[i]
      }
    } else if (match[4]) {
      current += '&lt;'
    }
  }
  lines.push(current + closeAll())
  // 如果源码以换行结尾，highlight 输出末尾不会有额外空行，保持一致
  return { lines, language: lang, supported: true }
}

export function detectLanguage(filename: string, provided?: string): string | undefined {
  if (provided) return provided
  const base = filename.split('/').pop()?.toLowerCase() ?? ''
  if (base === 'dockerfile') return 'dockerfile'
  if (base === 'makefile') return 'makefile'
  const ext = base.includes('.') ? base.split('.').pop() ?? '' : ''
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    vue: 'xml', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', css: 'css', scss: 'scss', less: 'less', json: 'json',
    md: 'markdown', yml: 'yaml', yaml: 'yaml', py: 'python', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust',
    c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', rb: 'ruby', sh: 'bash', bash: 'bash', sql: 'sql',
    toml: 'ini', ini: 'ini', swift: 'swift', dart: 'dart', lua: 'lua', r: 'r', scala: 'scala', gradle: 'gradle',
    bat: 'dos', ps1: 'powershell',
  }
  return map[ext]
}
