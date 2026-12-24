import { defineStore } from 'pinia'
import { db, ensureDbReady } from '@/storage/db'
import type { FileFavoriteEntry } from '@/shared/types'

export interface FileFavoriteInput {
  accountId: string
  repoFullName: string
  path: string
  name?: string
  kind: 'file' | 'dir'
  /** 收藏时所在的分支/引用；为空表示默认分支 */
  ref?: string
}

function favoriteId(accountId: string, repoFullName: string, path: string): string {
  return `${accountId}:${repoFullName}:${path}`
}

export function normalizeFavoritePath(path: string): string {
  return String(path ?? '').replace(/^\/+|\/+$/g, '').trim()
}

export const useFileFavoritesStore = defineStore('fileFavorites', {
  state: () => ({
    items: [] as FileFavoriteEntry[],
    initialized: false,
  }),
  actions: {
    async init() {
      if (this.initialized) return
      await ensureDbReady()
      this.items = await db.fileFavorites.toArray()
      this.initialized = true
    },
    /** 当前账号全部收藏（最近收藏在前） */
    listForAccount(accountId: string): FileFavoriteEntry[] {
      if (!accountId) return []
      return this.items.filter((item) => item.accountId === accountId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    },
    /** 指定仓库下的收藏（最近收藏在前） */
    listForRepo(accountId: string, repoFullName: string): FileFavoriteEntry[] {
      if (!accountId || !repoFullName) return []
      return this.items
        .filter((item) => item.accountId === accountId && item.repoFullName === repoFullName)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    },
    isFavorite(accountId: string, repoFullName: string, path: string): boolean {
      const clean = normalizeFavoritePath(path)
      if (!accountId || !repoFullName || !clean) return false
      return this.items.some((item) => item.accountId === accountId && item.repoFullName === repoFullName && item.path === clean)
    },
    async add(input: FileFavoriteInput): Promise<FileFavoriteEntry | null> {
      await this.init()
      const path = normalizeFavoritePath(input.path)
      if (!input.accountId || !input.repoFullName || !path) return null
      const id = favoriteId(input.accountId, input.repoFullName, path)
      const existing = this.items.find((item) => item.id === id)
      if (existing) return existing
      const entry: FileFavoriteEntry = {
        id,
        accountId: input.accountId,
        repoFullName: input.repoFullName,
        path,
        name: (input.name || path.split('/').pop() || path).trim(),
        kind: input.kind,
        ref: input.ref || undefined,
        createdAt: new Date().toISOString(),
      }
      await db.fileFavorites.put({ ...entry })
      this.items.push(entry)
      return entry
    },
    async remove(accountId: string, repoFullName: string, path: string): Promise<void> {
      await this.init()
      const id = favoriteId(accountId, repoFullName, normalizeFavoritePath(path))
      await db.fileFavorites.delete(id)
      this.items = this.items.filter((item) => item.id !== id)
    },
    /** 切换收藏状态，返回切换后是否为已收藏 */
    async toggle(input: FileFavoriteInput): Promise<boolean> {
      await this.init()
      const path = normalizeFavoritePath(input.path)
      if (this.isFavorite(input.accountId, input.repoFullName, path)) {
        await this.remove(input.accountId, input.repoFullName, path)
        return false
      }
      await this.add({ ...input, path })
      return true
    },
    async reload() {
      await ensureDbReady()
      this.items = await db.fileFavorites.toArray()
    },
    async clearForAccount(accountId: string): Promise<void> {
      await ensureDbReady()
      await db.fileFavorites.where('accountId').equals(accountId).delete()
      this.items = this.items.filter((item) => item.accountId !== accountId)
    },
  },
})
