import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { db, ensureDbReady } from '@/storage/db'
import { useFileFavoritesStore } from '@/stores/fileFavorites'
import { createBackupPayload, importBackup } from '@/domain/backup'
import { defaultSettings } from '@/stores/settings'

beforeEach(async () => {
  await ensureDbReady()
  await db.fileFavorites.clear()
  setActivePinia(createPinia())
})

describe('fileFavorites 文件/文件夹收藏', () => {
  it('收藏文件与文件夹，按仓库与账号隔离并按时间倒序', async () => {
    const store = useFileFavoritesStore()
    await store.add({ accountId: 'acc_a', repoFullName: 'acme/web', path: 'docs/guide.md', kind: 'file', name: 'guide.md' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await store.add({ accountId: 'acc_a', repoFullName: 'acme/web', path: '/docs/', kind: 'dir', name: 'docs' })
    await store.add({ accountId: 'acc_b', repoFullName: 'acme/web', path: 'docs/guide.md', kind: 'file' })

    const listA = store.listForRepo('acc_a', 'acme/web')
    expect(listA.map((item) => item.path)).toEqual(['docs', 'docs/guide.md'])
    expect(listA[0].kind).toBe('dir')
    expect(store.listForRepo('acc_b', 'acme/web')).toHaveLength(1)
    expect(store.listForRepo('acc_a', 'other/repo')).toHaveLength(0)
    expect(store.isFavorite('acc_a', 'acme/web', '/docs')).toBe(true)
    expect(store.isFavorite('acc_a', 'acme/web', 'docs/guide.md')).toBe(true)
    expect(store.isFavorite('acc_a', 'acme/web', 'README.md')).toBe(false)
  })

  it('toggle 切换收藏状态并持久化到 IndexedDB，新 store 可重新加载', async () => {
    const store = useFileFavoritesStore()
    expect(await store.toggle({ accountId: 'acc_a', repoFullName: 'acme/web', path: 'src', kind: 'dir' })).toBe(true)
    expect(await store.toggle({ accountId: 'acc_a', repoFullName: 'acme/web', path: 'README.md', kind: 'file', ref: 'dev' })).toBe(true)
    expect(store.isFavorite('acc_a', 'acme/web', 'src')).toBe(true)
    expect(store.listForRepo('acc_a', 'acme/web').find((item) => item.path === 'README.md')?.ref).toBe('dev')

    // 模拟刷新：新 store 从数据库读取
    setActivePinia(createPinia())
    const reloaded = useFileFavoritesStore()
    await reloaded.init()
    expect(reloaded.listForRepo('acc_a', 'acme/web').map((item) => item.path).sort()).toEqual(['README.md', 'src'])

    // 再次切换为取消收藏
    const store2 = useFileFavoritesStore()
    expect(await store2.toggle({ accountId: 'acc_a', repoFullName: 'acme/web', path: 'src', kind: 'dir' })).toBe(false)
    expect(store2.isFavorite('acc_a', 'acme/web', 'src')).toBe(false)
    expect(await db.fileFavorites.get('acc_a:acme/web:src')).toBeUndefined()
  })

  it('空账号、空仓库或空路径不会写入', async () => {
    const store = useFileFavoritesStore()
    expect(await store.add({ accountId: '', repoFullName: 'acme/web', path: 'src', kind: 'dir' })).toBeNull()
    expect(await store.add({ accountId: 'acc_a', repoFullName: '', path: 'src', kind: 'dir' })).toBeNull()
    expect(await store.add({ accountId: 'acc_a', repoFullName: 'acme/web', path: '   ', kind: 'dir' })).toBeNull()
    expect(await db.fileFavorites.count()).toBe(0)
  })

  it('clearForAccount 仅清理指定账号的收藏', async () => {
    const store = useFileFavoritesStore()
    await store.add({ accountId: 'acc_a', repoFullName: 'acme/web', path: 'a.md', kind: 'file' })
    await store.add({ accountId: 'acc_b', repoFullName: 'acme/web', path: 'b.md', kind: 'file' })
    await store.clearForAccount('acc_a')
    expect(store.listForAccount('acc_a')).toHaveLength(0)
    expect(store.listForAccount('acc_b')).toHaveLength(1)
    expect(await db.fileFavorites.count()).toBe(1)
  })

  it('随备份导出并在导入时恢复', async () => {
    const store = useFileFavoritesStore()
    await store.add({ accountId: 'acc_a', repoFullName: 'acme/web', path: 'docs', kind: 'dir', name: 'docs' })

    const payload = await createBackupPayload(defaultSettings(), false)
    expect(payload.fileFavorites?.map((item) => item.id)).toEqual(['acc_a:acme/web:docs'])

    await db.fileFavorites.clear()
    const restorePayload = {
      meta: { ...payload.meta, app: 'GiteeMate', kind: 'config', includesCredentials: false },
      accounts: [],
      settings: {},
      favorites: [],
      fileFavorites: [{ id: 'acc_a:acme/web:README.md', accountId: 'acc_a', repoFullName: 'acme/web', path: 'README.md', name: 'README.md', kind: 'file', ref: 'master', createdAt: '2026-12-24T00:00:00.000Z' }],
      recentRepos: [],
      searchHistory: [],
      localRepos: [],
    }
    await importBackup(JSON.stringify(restorePayload), '', 'merge')
    const restored = await db.fileFavorites.get('acc_a:acme/web:README.md')
    expect(restored?.kind).toBe('file')
    expect(restored?.ref).toBe('master')
  })
})

describe('library 仓库收藏移除', () => {
  it('removeFavorite 删除本地仓库收藏并同步状态', async () => {
    await db.favorites.clear()
    const { useLibraryStore } = await import('@/stores/library')
    const store = useLibraryStore()
    await store.init()
    const repo = { id: 1, owner: 'acme', name: 'web', fullName: 'acme/web', htmlUrl: 'https://gitee.com/acme/web', cloneUrl: 'https://gitee.com/acme/web.git', defaultBranch: 'master', private: false, fork: false, archived: false } as never
    await store.toggleFavorite(repo, 'acc_a')
    expect(store.isFavorite('acc_a', 'acme/web')).toBe(true)
    await store.removeFavorite('acc_a', 'acme/web')
    expect(store.isFavorite('acc_a', 'acme/web')).toBe(false)
    expect(await db.favorites.count()).toBe(0)
  })
})
