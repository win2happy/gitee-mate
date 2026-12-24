/** 通用格式化与工具函数（无业务逻辑） */

export function formatBytes(bytes?: number | null, digits = 1): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '—'
  if (bytes === 0) return '0 B'
  if (bytes < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / Math.pow(1024, i)
  return `${i === 0 ? value.toFixed(0) : value.toFixed(digits)} ${units[i]}`
}

export function formatNumber(value?: number | null, locale = 'zh-CN'): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—'
  try {
    return new Intl.NumberFormat(locale, { notation: value >= 10000 ? 'compact' : 'standard' }).format(value)
  } catch {
    return String(value)
  }
}

export function parseDate(value?: string | number | Date | null): Date | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatDateTime(value?: string | number | Date | null, locale = 'zh-CN'): string {
  const date = parseDate(value)
  if (!date) return '—'
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return date.toLocaleString()
  }
}

export function formatDate(value?: string | number | Date | null, locale = 'zh-CN'): string {
  const date = parseDate(value)
  if (!date) return '—'
  try {
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  } catch {
    return date.toLocaleDateString()
  }
}

export function formatRelative(value: string | number | Date | null | undefined, locale = 'zh-CN', now = Date.now()): string {
  const date = parseDate(value)
  if (!date) return '—'
  const diffSeconds = Math.round((date.getTime() - now) / 1000)
  const abs = Math.abs(diffSeconds)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const table: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ]
  if (abs < 10) return rtf.format(0, 'second')
  for (const [unit, seconds] of table) {
    if (abs >= seconds || unit === 'second') {
      return rtf.format(Math.round(diffSeconds / seconds), unit)
    }
  }
  return formatDateTime(value, locale)
}

export function formatDuration(ms?: number | null): string {
  if (ms === undefined || ms === null) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  const minutes = Math.floor(ms / 60000)
  const seconds = Math.round((ms % 60000) / 1000)
  if (minutes < 60) return `${minutes}m ${seconds}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

export function formatEta(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return `${Math.ceil(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

export function shortSha(sha?: string, len = 7): string {
  if (!sha) return '—'
  return sha.length > len ? sha.slice(0, len) : sha
}

export function truncate(text: string, max = 120): string {
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function debounce<T extends (...args: any[]) => void>(fn: T, wait = 300) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const debounced = (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => fn(...args), wait)
  }
  debounced.cancel = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  debounced.flush = (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer)
    fn(...args)
  }
  return debounced
}

/** 稳定序列化：用于缓存键，保证对象键顺序不影响结果 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

/** FNV-1a 32 位哈希（十六进制），用于缓存键等非安全场景 */
export function hashString(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function decodeBase64Utf8(input: string): string {
  const cleaned = (input || '').replace(/\s/g, '')
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder('utf-8').decode(bytes)
}

export function decodeBase64Bytes(input: string): Uint8Array {
  const cleaned = (input || '').replace(/\s/g, '')
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function basename(path: string): string {
  const clean = (path || '').replace(/\\/g, '/')
  return clean.slice(clean.lastIndexOf('/') + 1)
}

export function dirname(path: string): string {
  const clean = (path || '').replace(/\\/g, '/')
  const idx = clean.lastIndexOf('/')
  return idx <= 0 ? '' : clean.slice(0, idx)
}

export function extname(path: string): string {
  const base = basename(path).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot) : ''
}

export type FileKind = 'text' | 'image' | 'binary'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.avif'])
const BINARY_EXTS = new Set([
  '.zip', '.tar', '.gz', '.tgz', '.rar', '.7z', '.jar', '.war', '.apk', '.ipa', '.exe', '.msi', '.dll', '.so',
  '.dylib', '.bin', '.class', '.pyc', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.mp3', '.mp4',
  '.avi', '.mov', '.mkv', '.wav', '.flac', '.ogg', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.db', '.sqlite',
  '.psd', '.ai', '.sketch', '.wasm', '.o', '.a', '.lib', '.obj',
])

export function fileKind(name: string): FileKind {
  const ext = extname(name)
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (BINARY_EXTS.has(ext)) return 'binary'
  return 'text'
}

const EXT_LANG: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  vue: 'xml', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', css: 'css', scss: 'scss', less: 'less', json: 'json',
  md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', py: 'python', java: 'java', kt: 'kotlin',
  kts: 'kotlin', go: 'go', rs: 'rust', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php',
  rb: 'ruby', sh: 'bash', bash: 'bash', zsh: 'bash', sql: 'sql', toml: 'ini', ini: 'ini', dockerfile: 'dockerfile',
  swift: 'swift', dart: 'dart', lua: 'lua', r: 'r', scala: 'scala', gradle: 'gradle', bat: 'dos', ps1: 'powershell',
}

export function languageFromFilename(name: string): string | undefined {
  const base = basename(name).toLowerCase()
  if (base === 'dockerfile') return 'dockerfile'
  if (base === 'makefile') return 'makefile'
  const ext = extname(base).replace('.', '')
  return EXT_LANG[ext]
}

export function isImageFile(name: string): boolean {
  return fileKind(name) === 'image'
}

export function isTextFile(name: string): boolean {
  return fileKind(name) === 'text'
}

export function normalizeHexColor(color?: string): string {
  if (!color) return '#909399'
  const c = color.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(c)) return `#${c}`
  return '#909399'
}

/** 相对亮度，决定标签文字用浅色还是深色 */
export function isLightColor(hex: string): boolean {
  const c = normalizeHexColor(hex).slice(1)
  const r = parseInt(c.slice(0, 2), 16)
  const g = parseInt(c.slice(2, 4), 16)
  const b = parseInt(c.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 > 160
}

export function uniqueId(prefix = 'id'): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(16).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${random}`
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fallthrough to legacy path
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function parseISODateOnly(value?: string): string | undefined {
  const d = parseDate(value)
  if (!d) return undefined
  return d.toISOString().slice(0, 10)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
