import { defineStore } from 'pinia'
import { db, ensureDbReady } from '@/storage/db'
import type { FavoriteEntry, RecentRepoEntry, Repo } from '@/shared/types'

export const DEFAULT_FAVORITE_GROUP = ''

function favoriteId(accountId: string, repoFullName: string): string {
  return `${accountId}:${repoFullName}`
}

export const useLibraryStore = defineStore('library', {
  state: () => ({
    favorites: [] as FavoriteEntry[],
    recentRepos: [] as RecentRepoEntry[],
    initialized: false,
  }),
  getters: {
    favoriteGroups(state): string[] {
      const set = new Set<string>()
      for (const fav of state.favorites) {
        if (fav.group) set.add(fav.group)
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b))
    },
  },
  actions: {
    async init() {
      if (this.initialized) return
      await ensureDbReady()
      this.favorites = await db.favorites.toArray()
      this.recentRepos = await db.recentRepos.toArray()
      this.initialized = true
    },
    favoritesFor(accountId: string): FavoriteEntry[] {
      return this.favorites
        .filter((f) => f.accountId === accountId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    },
    recentFor(accountId: string): RecentRepoEntry[] {
      return this.recentRepos
        .filter((r) => r.accountId === accountId)
        .sort((a, b) => (a.visitedAt < b.visitedAt ? 1 : -1))
    },
    isFavorite(accountId: string, repoFullName: string): boolean {
      return this.favorites.some((f) => f.accountId === accountId && f.repoFullName === repoFullName)
    },
    getFavorite(accountId: string, repoFullName: string): FavoriteEntry | undefined {
      return this.favorites.find((f) => f.accountId === accountId && f.repoFullName === repoFullName)
    },
    async toggleFavorite(repo: Repo, accountId: string, group = DEFAULT_FAVORITE_GROUP): Promise<boolean> {
      await this.init()
      const id = favoriteId(accountId, repo.fullName)
      const existing = this.favorites.find((f) => f.id === id)
      if (existing) {
        await db.favorites.delete(id)
        this.favorites = this.favorites.filter((f) => f.id !== id)
        return false
      }
      const entry: FavoriteEntry = {
        id,
        accountId,
        repoFullName: repo.fullName,
        group: group || DEFAULT_FAVORITE_GROUP,
        repo: { ...repo, accountId },
        createdAt: new Date().toISOString(),
      }
      await db.favorites.put({ ...entry })
      this.favorites.push(entry)
      return true
    },
    async removeFavorite(accountId: string, repoFullName: string): Promise<void> {
      if (!accountId) return
      await this.init()
      const id = favoriteId(accountId, repoFullName)
      await db.favorites.delete(id)
      this.favorites = this.favorites.filter((f) => f.id !== id)
    },
    async updateFavoriteGroup(accountId: string, repoFullName: string, group: string): Promise<void> {
      const id = favoriteId(accountId, repoFullName)
      const entry = this.favorites.find((f) => f.id === id)
      if (!entry) return
      entry.group = group
      await db.favorites.put({ ...entry })
    },
    async recordVisit(repo: Repo, accountId: string): Promise<void> {
      if (!accountId) return
      await this.init()
      const id = favoriteId(accountId, repo.fullName)
      const entry: RecentRepoEntry = {
        id,
        accountId,
        repoFullName: repo.fullName,
        repo: { ...repo, accountId },
        visitedAt: new Date().toISOString(),
      }
      const existing = this.recentRepos.find((r) => r.id === id)
      if (existing) {
        existing.visitedAt = entry.visitedAt
        existing.repo = entry.repo
      } else {
        this.recentRepos.push(entry)
      }
      await db.recentRepos.put({ ...entry })
      // 每个账号最多保留 100 条最近访问
      const list = this.recentFor(accountId)
      if (list.length > 100) {
        const stale = list.slice(100)
        await db.recentRepos.bulkDelete(stale.map((r) => r.id))
        const staleIds = new Set(stale.map((r) => r.id))
        this.recentRepos = this.recentRepos.filter((r) => !staleIds.has(r.id))
      }
    },
    async removeRecent(accountId: string, repoFullName: string): Promise<void> {
      const id = favoriteId(accountId, repoFullName)
      await db.recentRepos.delete(id)
      this.recentRepos = this.recentRepos.filter((r) => r.id !== id)
    },
    async reload() {
      await ensureDbReady()
      this.favorites = await db.favorites.toArray()
      this.recentRepos = await db.recentRepos.toArray()
    },
    async clearForAccount(accountId: string): Promise<void> {
      await db.favorites.where('accountId').equals(accountId).delete()
      await db.recentRepos.where('accountId').equals(accountId).delete()
      this.favorites = this.favorites.filter((f) => f.accountId !== accountId)
      this.recentRepos = this.recentRepos.filter((r) => r.accountId !== accountId)
    },
  },
})
