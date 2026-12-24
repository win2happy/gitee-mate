/**
 * 日志与导出脱敏工具。
 * 规则：任何日志、备份元信息、诊断包在写出前都经过此处；已知令牌等敏感值会被按值替换。
 */

export const SENSITIVE_KEYS = [
  'access_token',
  'token',
  'authorization',
  'password',
  'passwd',
  'secret',
  'private_key',
  'privatekey',
  'ssh_key',
  'api_key',
  'refresh_token',
  'client_secret',
  'passphrase',
  'webhook_password',
]

const knownSecrets = new Set<string>()

/** 注册需要按值脱敏的敏感串（Token、口令等）。仅保存在内存。 */
export function registerSecret(value: string | null | undefined): void {
  if (value && value.length >= 8) knownSecrets.add(value)
}

export function clearSecrets(): void {
  knownSecrets.clear()
}

export function maskToken(value: string): string {
  if (!value) return ''
  if (value.length <= 8) return '****'
  return `${value.slice(0, 4)}****${value.slice(-4)}`
}

export function maskEmail(value: string): string {
  if (!value) return ''
  const at = value.indexOf('@')
  if (at <= 0) return '***'
  return `${value[0]}***${value.slice(at)}`
}

export function maskFingerprint(value: string): string {
  if (!value) return ''
  const parts = value.split(':')
  if (parts.length >= 4) return `${parts.slice(0, 2).join(':')}:****:${parts[parts.length - 1]}`
  return maskToken(value)
}

function replaceKnownSecrets(input: string): string {
  let out = input
  for (const secret of knownSecrets) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join(maskToken(secret))
    }
  }
  return out
}

export function redactString(value: string, options: { email?: boolean } = {}): string {
  if (!value) return value
  let out = replaceKnownSecrets(value)
  out = out.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '$1 <redacted> $2')
  out = out.replace(/\b(authorization)\s*[:=]\s*([^\r\n]+)/gi, '$1: <redacted>')
  out = out.replace(/\b(Bearer|token|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi, '$1 <redacted>')
  out = out.replace(
    /\b(access_token|refresh_token|client_secret|private_token|token|password|passwd|passphrase|secret|api_key|ssh_key)=([^&\s"'<>]+)/gi,
    '$1=<redacted>',
  )
  // URL 内嵌账号密码：https://user:pass@host → https://user:****@host
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1$2:****@')
  if (options.email) {
    out = out.replace(/([A-Za-z0-9._%+-])([A-Za-z0-9._%+-]*)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***@$3')
  }
  return out
}

/** 去掉 URL 查询参数中的 access_token 等敏感参数，用于日志和展示 */
export function redactUrl(url: string): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_KEYS.includes(key.toLowerCase())) parsed.searchParams.set(key, '<redacted>')
    }
    // 去掉 origin 中的账号密码
    if (parsed.username) parsed.username = parsed.username.slice(0, 2) + '***'
    if (parsed.password) parsed.password = '****'
    return replaceKnownSecrets(parsed.toString()).replace(/%3Credacted%3E/gi, '<redacted>')
  } catch {
    return redactString(url)
  }
}

export function redactDeep(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactString(value)
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message), code: (value as { code?: string }).code }
  }
  if (seen.has(value as object)) return '[circular]'
  seen.add(value as object)
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, seen))
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.includes(key.toLowerCase())) {
      out[key] = '<redacted>'
    } else {
      out[key] = redactDeep(val, seen)
    }
  }
  return out
}

/** 匿名化错误对象，用于诊断包 */
export function serializeError(error: unknown): Record<string, unknown> {
  if (isRecord(error)) {
    const out: Record<string, unknown> = {}
    for (const key of ['name', 'message', 'code', 'status', 'statusText', 'retryable']) {
      if (key in error) out[key] = typeof error[key] === 'string' ? redactString(error[key] as string, { email: true }) : error[key]
    }
    return out
  }
  return { message: redactString(String(error), { email: true }) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** 清理下载文件名：移除路径分隔符、控制字符、路径穿越、Windows 保留名和尾部点/空格 */
export function sanitizeFileName(input: string, fallback = 'download.bin'): string {
  let name = (input || '').trim()
  // 去掉可能存在的目录部分（同时处理 / 与 \）
  name = name.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
  name = name.replace(/^\.+/, '')
  name = name.replace(/[. ]+$/, '')
  if (!name) name = fallback
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`
  if (name.length > 180) {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ''
    name = name.slice(0, 180 - ext.length) + ext
  }
  return name || fallback
}

/** 文件名冲突时追加 (1)、(2) ... */
export function dedupeFileName(name: string, existing: Set<string>): string {
  if (!existing.has(name.toLowerCase())) return name
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 1; i < 10000; i++) {
    const candidate = `${base} (${i})${ext}`
    if (!existing.has(candidate.toLowerCase())) return candidate
  }
  return `${base}-${Date.now()}${ext}`
}

const RISKY_EXTENSIONS = new Set([
  '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.lnk',
  '.sh', '.bash', '.zsh', '.app', '.dmg', '.pkg', '.deb', '.rpm', '.apk', '.jar', '.reg', '.dll',
])

/** 可执行/脚本类文件提示风险，不阻止下载但需要用户确认 */
export function isRiskyFile(name: string): boolean {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return false
  return RISKY_EXTENSIONS.has(lower.slice(dot))
}

/** 相对路径安全校验：禁止绝对路径、盘符、.. 穿越与空字节 */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.includes('\u0000')) return false
  if (/^[a-zA-Z]:/.test(path)) return false
  if (path.startsWith('/') || path.startsWith('\\')) return false
  const parts = path.split(/[\\/]+/)
  if (parts.some((p) => p === '..')) return false
  return true
}

export function normalizeRepoPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

/** 校验保存在目标目录内的文件名不会穿越 */
export function isSafeChildName(name: string): boolean {
  return !!name && !/[\\/]/.test(name) && name !== '.' && name !== '..' && !name.includes('\u0000')
}
