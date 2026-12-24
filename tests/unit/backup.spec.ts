import { beforeEach, describe, expect, it } from 'vitest'
import { db, ensureDbReady } from '@/storage/db'
import { getSecureStore, tokenKey } from '@/storage/secureStore'
import { decryptText } from '@/storage/crypto'
import { defaultSettings, mergeSettings } from '@/stores/settings'
import { createBackupPayload, exportEncryptedBackup, exportRedactedConfig, importBackup } from '@/domain/backup'
import type { EncryptedEnvelope } from '@/shared/types'

const TEST_TOKEN = 'gitee_secret_token_1234567890'
const PASSPHRASE = 'backup-passphrase-123'

async function clearAll() {
  await ensureDbReady()
  await Promise.all([
    db.accounts.clear(),
    db.favorites.clear(),
    db.recentRepos.clear(),
    db.searchHistory.clear(),
    db.localRepos.clear(),
    db.cache.clear(),
    db.downloads.clear(),
  ])
  await getSecureStore().clear().catch(() => undefined)
}

async function seedAccount(id = 'acc_alice', token: string | null = TEST_TOKEN) {
  const login = id.replace(/^acc_/, '')
  await db.accounts.put({
    id,
    login,
    name: login,
    email: `${login}@example.com`,
    avatarUrl: '',
    htmlUrl: `https://gitee.com/${login}`,
    scopes: ['projects', 'issues'],
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    note: '工作账号',
    group: '工作',
    authMode: 'header',
    hasToken: !!token,
  })
  if (token) await getSecureStore().set(tokenKey(id), token)
}

beforeEach(async () => {
  await clearAll()
})

describe('脱敏配置导出', () => {
  it('不包含令牌、锁定凭据与主机指纹', async () => {
    await seedAccount()
    await db.favorites.put({
      id: 'acc_alice:oschina/git-osc',
      accountId: 'acc_alice',
      repoFullName: 'oschina/git-osc',
      group: '常用',
      createdAt: '2026-01-02T00:00:00.000Z',
    })
    await db.localRepos.put({
      id: 'lr1',
      accountId: 'acc_alice',
      repoFullName: 'oschina/git-osc',
      localPath: '/repo/git-osc',
      linkedAt: '2026-01-02T00:00:00.000Z',
    })
    const settings = defaultSettings()
    settings.lock = { enabled: true, mode: 'pin', salt: 'salt', hash: 'hashvalue', autoLock: 'background', timeoutMinutes: 5 }
    settings.sshKnownHosts = { 'gitee.com': 'SHA256:abc' }

    const text = await exportRedactedConfig(settings)
    expect(text).not.toContain(TEST_TOKEN)
    const parsed = JSON.parse(text)
    expect(parsed.meta.app).toBe('GiteeMate')
    expect(parsed.meta.includesCredentials).toBe(false)
    expect(parsed.accounts[0].token).toBeUndefined()
    expect(parsed.accounts[0].note).toBe('工作账号')
    expect(parsed.settings.lock.enabled).toBe(false)
    expect(parsed.settings.lock.hash).toBe('')
    expect(parsed.settings.sshKnownHosts).toEqual({})
    expect(parsed.favorites).toHaveLength(1)
    expect(parsed.localRepos[0].localPath).toBe('/repo/git-osc')
  })
})

describe('加密备份与恢复', () => {
  it('加密备份不暴露明文，正确密码可还原账号与令牌', async () => {
    await seedAccount()
    await db.favorites.put({ id: 'acc_alice:o/r', accountId: 'acc_alice', repoFullName: 'o/r', group: '', createdAt: '2026-01-02T00:00:00.000Z' })
    const settings = defaultSettings()
    settings.theme = 'dark'
    settings.locale = 'en-US'

    const envelope = await exportEncryptedBackup(settings, PASSPHRASE, true, 1000)
    const serialized = JSON.stringify(envelope)
    expect(serialized).not.toContain('alice')
    expect(serialized).not.toContain(TEST_TOKEN)
    expect(envelope.format).toBe('gitee-mate-backup')
    expect(envelope.alg).toBe('AES-GCM')
    const plain = await decryptText(envelope, PASSPHRASE)
    expect(JSON.parse(plain).accounts[0].token).toBe(TEST_TOKEN)

    // 清空后用正确密码恢复（覆盖模式）
    await clearAll()
    const summary = await importBackup(serialized, PASSPHRASE, 'replace')
    expect(summary.kind).toBe('encrypted')
    expect(summary.added).toBe(1)
    expect(summary.tokenCount).toBe(1)
    const restored = await db.accounts.get('acc_alice')
    expect(restored?.login).toBe('alice')
    expect(restored?.status).toBe('active')
    expect(await getSecureStore().get(tokenKey('acc_alice'))).toBe(TEST_TOKEN)
    expect((await db.favorites.toArray())).toHaveLength(1)
    expect(summary.restoredSettings?.theme).toBe('dark')
  })

  it('不包含凭据的加密备份不会写入令牌，导入账号标记为未知', async () => {
    const settings = defaultSettings()
    await seedAccount('acc_without_token', null)
    const envelope = await exportEncryptedBackup(settings, PASSPHRASE, false, 1000)
    await clearAll()
    const summary = await importBackup(JSON.stringify(envelope), PASSPHRASE, 'merge')
    expect(summary.tokenCount).toBe(0)
    const account = await db.accounts.get('acc_without_token')
    expect(account?.hasToken).toBe(false)
    expect(account?.status).toBe('unknown')
    expect(await getSecureStore().get(tokenKey('acc_without_token'))).toBeNull()
  })

  it('密码错误时抛出 DECRYPT_FAILED 且不修改现有数据', async () => {
    await seedAccount('acc_keep', 'keep-token-123456')
    const envelope = await exportEncryptedBackup(defaultSettings(), PASSPHRASE, true, 1000)
    await expect(importBackup(JSON.stringify(envelope), 'wrong-password', 'replace')).rejects.toMatchObject({ code: 'DECRYPT_FAILED' })
    expect(await db.accounts.get('acc_keep')).toBeTruthy()
    expect(await getSecureStore().get(tokenKey('acc_keep'))).toBe('keep-token-123456')
  })

  it('无效文件格式会报错', async () => {
    await expect(importBackup('not json', '', 'merge')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(importBackup(JSON.stringify({ hello: 'world' }), '', 'merge')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(importBackup(JSON.stringify({ format: 'gitee-mate-backup', ciphertext: 'x' }), 'p', 'merge')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('脱敏配置导入无需密码，账号标记缺少令牌', async () => {
    await seedAccount()
    const configText = await exportRedactedConfig(defaultSettings())
    await clearAll()
    const summary = await importBackup(configText, '', 'merge')
    expect(summary.kind).toBe('config')
    expect(summary.added).toBe(1)
    expect(summary.tokenCount).toBe(0)
    const account = await db.accounts.get('acc_alice')
    expect(account?.hasToken).toBe(false)
    expect(account?.status).toBe('unknown')
    expect(await getSecureStore().get(tokenKey('acc_alice'))).toBeNull()
  })

  it('合并模式保留已有账号并新增备份中的其他账号', async () => {
    await seedAccount('acc_alice')
    await seedAccount('acc_other', 'other-token-123456')
    const envelope = await exportEncryptedBackup(defaultSettings(), PASSPHRASE, true, 1000)
    await clearAll()
    await seedAccount('acc_alice', 'new-token-123456')
    const summary = await importBackup(JSON.stringify(envelope), PASSPHRASE, 'merge')
    expect(summary.added).toBe(1)
    expect(summary.updated).toBe(1)
    expect(summary.tokenCount).toBe(2)
    expect(await db.accounts.get('acc_other')).toBeTruthy()
    // 合并时备份中的令牌覆盖更新
    expect(await getSecureStore().get(tokenKey('acc_alice'))).toBe(TEST_TOKEN)
  })

  it('createBackupPayload 依据开关决定是否读取令牌', async () => {
    await seedAccount()
    const without = await createBackupPayload(defaultSettings(), false)
    expect(without.accounts[0].token).toBeUndefined()
    const withToken = await createBackupPayload(defaultSettings(), true)
    expect(withToken.accounts[0].token).toBe(TEST_TOKEN)
    expect(withToken.meta.includesCredentials).toBe(true)
  })

  it('mergeSettings 深合并通知与锁设置', () => {
    const merged = mergeSettings({ theme: 'dark', notificationPrefs: { pollSeconds: 60 } as any, lock: { autoLock: 'minutes' } as any })
    expect(merged.theme).toBe('dark')
    expect(merged.notificationPrefs.pollSeconds).toBe(60)
    expect(merged.notificationPrefs.events.issue).toBe(true)
    expect(merged.lock.autoLock).toBe('minutes')
    expect(merged.lock.enabled).toBe(false)
  })
})
