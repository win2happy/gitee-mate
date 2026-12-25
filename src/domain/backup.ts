import { db, ensureDbReady } from '@/storage/db'
import { normalizeGiteeAssetUrl } from '@/shared/url'
import { decryptText, encryptText } from '@/storage/crypto'
import { getSecureStore, tokenKey } from '@/storage/secureStore'
import { registerSecret } from '@/shared/redact'
import { GiteeApiError, isGiteeApiError } from '@/shared/errors'
import { defaultLockSettings, mergeSettings } from '@/stores/settings'
import type {
  Account,
  BackupPayload,
  EncryptedEnvelope,
  Settings,
} from '@/shared/types'

export interface BackupSummary {
  kind: 'config' | 'encrypted'
  added: number
  updated: number
  tokenCount: number
  restoredSettings?: Partial<Settings>
}

const BACKUP_FORMAT = 'gitee-mate-backup'
const BACKUP_MAX_BYTES = 20 * 1024 * 1024

function sanitizeSettingsForBackup(settings: Settings): Partial<Settings> {
  const copy: Partial<Settings> = { ...settings }
  copy.lock = { ...defaultLockSettings(), autoLock: settings.lock.autoLock, timeoutMinutes: settings.lock.timeoutMinutes }
  copy.sshKnownHosts = {}
  copy.sshPassphraseSaved = false
  return copy
}

/** 生成备份载荷；includeCredentials 时才会读取本机安全存储中的令牌（仅在内存中，随后整体加密） */
export async function createBackupPayload(settings: Settings, includeCredentials: boolean): Promise<BackupPayload> {
  await ensureDbReady()
  const [accounts, favorites, fileFavorites, recentRepos, searchHistory, localRepos] = await Promise.all([
    db.accounts.toArray(),
    db.favorites.toArray(),
    db.fileFavorites.toArray(),
    db.recentRepos.toArray(),
    db.searchHistory.toArray(),
    db.localRepos.toArray(),
  ])
  const accountsOut: Array<Account & { token?: string }> = []
  if (includeCredentials) {
    const store = getSecureStore()
    for (const account of accounts) {
      const token = await store.get(tokenKey(account.id)).catch(() => null)
      if (token) registerSecret(token)
      accountsOut.push({ ...account, token: token ?? undefined })
    }
  } else {
    for (const account of accounts) accountsOut.push({ ...account })
  }
  return {
    meta: {
      app: 'GiteeMate',
      version: __APP_VERSION__,
      exportedAt: new Date().toISOString(),
      kind: includeCredentials ? 'encrypted' : 'config',
      includesCredentials: includeCredentials,
    },
    accounts: accountsOut,
    settings: sanitizeSettingsForBackup(settings),
    favorites,
    fileFavorites,
    recentRepos,
    searchHistory: searchHistory.map(({ id: _id, ...rest }) => rest as typeof searchHistory[number]),
    localRepos,
  }
}

/** 导出脱敏配置（不含令牌、锁定凭据与本机主机指纹） */
export async function exportRedactedConfig(settings: Settings): Promise<string> {
  const payload = await createBackupPayload(settings, false)
  return JSON.stringify(payload, null, 2)
}

/** 导出 AES-GCM 加密备份（PBKDF2-SHA256 派生密钥） */
export async function exportEncryptedBackup(
  settings: Settings,
  passphrase: string,
  includeCredentials: boolean,
  iterations = 210_000,
): Promise<EncryptedEnvelope> {
  if (!passphrase || passphrase.length < 8) {
    throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '备份密码至少需要 8 位' })
  }
  const payload = await createBackupPayload(settings, includeCredentials)
  payload.meta.kind = 'encrypted'
  const blob = await encryptText(JSON.stringify(payload), passphrase, iterations)
  return {
    format: BACKUP_FORMAT,
    version: 1,
    alg: blob.alg,
    kdf: blob.kdf,
    iterations: blob.iterations,
    salt: blob.salt,
    iv: blob.iv,
    ciphertext: blob.ciphertext,
    meta: {
      exportedAt: payload.meta.exportedAt,
      version: payload.meta.version,
    },
  }
}

function isBackupPayload(value: unknown): value is BackupPayload {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return !!v.meta && (v.meta as Record<string, unknown>).app === 'GiteeMate' && Array.isArray(v.accounts)
}

function isEnvelope(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return v.format === BACKUP_FORMAT && typeof v.ciphertext === 'string' && typeof v.salt === 'string'
}

async function decryptEnvelopeText(envelope: EncryptedEnvelope, passphrase: string): Promise<string> {
  try {
    return await decryptText(
      { alg: 'AES-GCM', kdf: 'PBKDF2-SHA256', iterations: envelope.iterations, salt: envelope.salt, iv: envelope.iv, ciphertext: envelope.ciphertext },
      passphrase,
    )
  } catch {
    throw new GiteeApiError({ code: 'DECRYPT_FAILED', message: '备份密码错误或文件已损坏' })
  }
}

/**
 * 导入备份：
 * - 脱敏配置：无需密码，账号不含令牌；合并/覆盖均可。
 * - 加密备份：需要密码，解密失败时不会修改任何现有数据。
 */
export async function importBackup(
  text: string,
  passphrase: string,
  mode: 'merge' | 'replace',
): Promise<BackupSummary> {
  await ensureDbReady()
  if (!text || new TextEncoder().encode(text).length > BACKUP_MAX_BYTES) {
    throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '备份文件为空或过大' })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '备份文件不是有效的 JSON' })
  }

  let payload: BackupPayload
  let kind: 'config' | 'encrypted' = 'config'
  if (isEnvelope(parsed)) {
    const plain = await decryptEnvelopeText(parsed, passphrase || '')
    let inner: unknown
    try {
      inner = JSON.parse(plain)
    } catch {
      throw new GiteeApiError({ code: 'DECRYPT_FAILED', message: '备份内容无法解析' })
    }
    if (!isBackupPayload(inner)) {
      throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '备份内容格式不正确' })
    }
    payload = inner
    kind = 'encrypted'
  } else if (isBackupPayload(parsed)) {
    payload = parsed
  } else {
    throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '备份文件格式不正确' })
  }

  const store = getSecureStore()
  const existingAccounts = await db.accounts.toArray()
  const existingById = new Map(existingAccounts.map((a) => [a.id, a]))
  let added = 0
  let updated = 0
  let tokenCount = 0

  if (mode === 'replace') {
    await db.transaction('rw', [db.accounts, db.cache, db.favorites, db.fileFavorites, db.recentRepos, db.searchHistory, db.downloads, db.localRepos], async () => {
      await Promise.all([
        db.accounts.clear(),
        db.cache.clear(),
        db.favorites.clear(),
        db.fileFavorites.clear(),
        db.recentRepos.clear(),
        db.searchHistory.clear(),
        db.downloads.clear(),
        db.localRepos.clear(),
      ])
    })
    try {
      await store.clear()
    } catch {
      // ignore
    }
  }

  // 准备令牌（在写入账号前完成校验，避免半成品状态）
  const tokensToWrite: Array<{ id: string; token: string }> = []
  const preparedAccounts: Array<{ account: Account; isUpdate: boolean; hadToken: boolean }> = []
  for (const raw of payload.accounts) {
    const existing = existingById.get(raw.id) ?? existingAccounts.find((a) => a.login.toLowerCase() === raw.login?.toLowerCase())
    const account: Account = {
      id: existing?.id ?? raw.id,
      login: raw.login,
      name: raw.name,
      avatarUrl: normalizeGiteeAssetUrl(raw.avatarUrl),
      email: raw.email,
      htmlUrl: raw.htmlUrl,
      scopes: Array.isArray(raw.scopes) ? raw.scopes : [],
      status: raw.status ?? 'unknown',
      statusMessage: raw.statusMessage,
      lastVerifiedAt: raw.lastVerifiedAt,
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      note: raw.note,
      group: raw.group,
      defaultRepoSort: raw.defaultRepoSort,
      cacheTtlMinutes: raw.cacheTtlMinutes,
      authMode: raw.authMode === 'query' ? 'query' : 'header',
      rateLimitRemaining: raw.rateLimitRemaining,
      hasToken: existing?.hasToken ?? false,
    }
    const token = typeof raw.token === 'string' && raw.token ? raw.token : undefined
    if (token) {
      tokensToWrite.push({ id: account.id, token })
      registerSecret(token)
      account.hasToken = true
      account.status = 'active'
      account.statusMessage = undefined
    } else {
      // 没有令牌：新账号标记为未知；已有账号沿用现有令牌与状态
      if (!existing) {
        account.hasToken = false
        account.status = 'unknown'
        account.statusMessage = '导入的配置不含令牌'
      } else if (!existing.hasToken) {
        account.hasToken = false
      }
    }
    preparedAccounts.push({ account, isUpdate: !!existing, hadToken: !!existing?.hasToken })
  }

  for (const { id, token } of tokensToWrite) {
    await store.set(tokenKey(id), token)
    tokenCount++
  }

  await db.transaction('rw', [db.accounts, db.favorites, db.fileFavorites, db.recentRepos, db.searchHistory, db.localRepos], async () => {
    for (const item of preparedAccounts) {
      await db.accounts.put({ ...item.account })
      if (item.isUpdate) updated++
      else added++
    }
    for (const fav of payload.favorites ?? []) {
      if (!fav?.id || !fav?.accountId) continue
      await db.favorites.put({ ...fav })
    }
    for (const fav of payload.fileFavorites ?? []) {
      if (!fav?.id || !fav?.accountId || !fav?.repoFullName || !fav?.path) continue
      await db.fileFavorites.put({ ...fav })
    }
    for (const recent of payload.recentRepos ?? []) {
      if (!recent?.id || !recent?.accountId) continue
      await db.recentRepos.put({ ...recent })
    }
    for (const history of payload.searchHistory ?? []) {
      if (!history || !history.keyword) continue
      await db.searchHistory.add({ accountId: history.accountId, keyword: history.keyword, scope: history.scope, createdAt: history.createdAt ?? new Date().toISOString() })
    }
    for (const local of payload.localRepos ?? []) {
      if (!local?.id || !local?.localPath) continue
      await db.localRepos.put({ ...local })
    }
  })

  const restoredSettings = payload.settings ? sanitizeSettingsForBackup(mergeSettings(payload.settings)) : undefined
  return { kind, added, updated, tokenCount, restoredSettings }
}

export function isBackupError(error: unknown): boolean {
  if (!isGiteeApiError(error)) return false
  return ['DECRYPT_FAILED', 'VALIDATION_ERROR'].includes(error.code)
}
