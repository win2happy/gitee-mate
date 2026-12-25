import { defineStore } from 'pinia'
import { normalizeGiteeAssetUrl } from '@/shared/url'
import type { Account, AccountStatus, RateLimitInfo, RepoSortField } from '@/shared/types'
import { db, ensureDbReady } from '@/storage/db'
import { getSecureStore, tokenKey } from '@/storage/secureStore'
import { registerSecret } from '@/shared/redact'
import { uniqueId } from '@/shared/format'
import { GiteeApiError, isGiteeApiError, toGiteeApiError } from '@/shared/errors'
import { validateToken, type ValidatedUser } from '@/api/gitee'
import { setAuthFallbackHandler, setAuthResolver, type AuthContext } from '@/api/client'
import { useLogStore } from './log'

const CURRENT_ACCOUNT_KEY = 'gitee-mate:current-account'
let apiHooksRegistered = false

export interface AccountAddOptions {
  note?: string
  group?: string
  cacheTtlMinutes?: number
  defaultRepoSort?: RepoSortField
}

export type AccountAddResult =
  | { duplicate: false; account: Account }
  | { duplicate: true; existing: Account; validated: ValidatedUser }

export interface AccountUpdatePatch {
  note?: string
  group?: string
  cacheTtlMinutes?: number | null
  defaultRepoSort?: RepoSortField
  sortOrder?: number
}

function sanitizeAccountId(login: string): string {
  const safe = login.toLowerCase().replace(/[^a-z0-9_-]/g, '_')
  return `acc_${safe || uniqueId('u')}`
}

function createAccountFromValidated(validated: ValidatedUser, token: string, options: AccountAddOptions = {}): Account {
  const now = new Date().toISOString()
  return {
    id: sanitizeAccountId(validated.login),
    login: validated.login,
    name: validated.name,
    avatarUrl: validated.avatarUrl,
    email: validated.email,
    htmlUrl: validated.htmlUrl,
    scopes: validated.scopes,
    status: 'active',
    lastVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
    note: options.note?.trim() || undefined,
    group: options.group?.trim() || undefined,
    defaultRepoSort: options.defaultRepoSort,
    cacheTtlMinutes: options.cacheTtlMinutes,
    authMode: 'header',
    rateLimitRemaining: validated.rateLimit.remaining,
    hasToken: true,
  }
}

function statusFromError(error: GiteeApiError): AccountStatus {
  switch (error.code) {
    case 'AUTH_INVALID':
      return 'invalid'
    case 'AUTH_SCOPE_INSUFFICIENT':
    case 'FORBIDDEN':
      return 'scope_insufficient'
    case 'RATE_LIMITED':
      return 'rate_limited'
    case 'NETWORK_ERROR':
    case 'TIMEOUT':
      return 'network_error'
    default:
      return 'unknown'
  }
}

export const useAccountStore = defineStore('account', {
  state: () => ({
    accounts: [] as Account[],
    currentAccountId: '',
    initialized: false,
    validating: {} as Record<string, boolean>,
    lastValidationError: '' as string,
  }),
  getters: {
    currentAccount(state): Account | null {
      return state.accounts.find((a) => a.id === state.currentAccountId) ?? null
    },
    sortedAccounts(state): Account[] {
      return [...state.accounts].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    },
    accountGroups(state): string[] {
      const set = new Set<string>()
      for (const account of state.accounts) {
        if (account.group) set.add(account.group)
      }
      return Array.from(set)
    },
    activeCount(state): number {
      return state.accounts.filter((a) => a.status === 'active').length
    },
    hasAccounts(state): boolean {
      return state.accounts.length > 0
    },
  },
  actions: {
    registerApiHooks() {
      if (apiHooksRegistered) return
      apiHooksRegistered = true
      setAuthResolver(async (accountId: string): Promise<AuthContext | null> => {
        if (!accountId || accountId === '__token_check__') return null
        const token = await getSecureStore().get(tokenKey(accountId))
        if (!token) return null
        const account = this.accounts.find((a) => a.id === accountId) ?? (await db.accounts.get(accountId))
        if (!account) return null
        registerSecret(token)
        return { accountId, token, authMode: account.authMode ?? 'header', login: account.login }
      })
      setAuthFallbackHandler(async (accountId: string) => {
        if (!accountId || accountId === '__token_check__') return
        const account = this.accounts.find((a) => a.id === accountId)
        if (!account || account.authMode === 'query') return
        account.authMode = 'query'
        account.updatedAt = new Date().toISOString()
        await db.accounts.put({ ...account })
      })
    },
    async init() {
      if (this.initialized) return
      await ensureDbReady()
      this.registerApiHooks()
      const rows = await db.accounts.toArray()
      rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      this.accounts = rows.map((account) => ({ ...account, avatarUrl: normalizeGiteeAssetUrl(account.avatarUrl) }))
      let stored = ''
      try {
        stored = localStorage.getItem(CURRENT_ACCOUNT_KEY) ?? ''
      } catch {
        stored = ''
      }
      if (stored && rows.some((a) => a.id === stored)) {
        this.currentAccountId = stored
      } else if (rows.length > 0) {
        this.currentAccountId = rows[0].id
      } else {
        this.currentAccountId = ''
      }
      await this.hydrateTokenFlags()
      this.initialized = true
    },
    async hydrateTokenFlags() {
      const store = getSecureStore()
      for (const account of this.accounts) {
        try {
          const token = await store.get(tokenKey(account.id))
          account.hasToken = !!token
          if (token) registerSecret(token)
        } catch {
          account.hasToken = account.hasToken ?? false
        }
      }
    },
    async log(action: string, result: 'success' | 'failed' | 'canceled', message: string, extra: { accountId?: string; errorCode?: string; durationMs?: number } = {}) {
      try {
        await useLogStore().logOperation({ module: 'account', action, result, message, ...extra })
      } catch {
        // 日志失败不影响主流程
      }
    },
    async addAccountByToken(rawToken: string, options: AccountAddOptions = {}): Promise<AccountAddResult> {
      await this.init()
      const token = rawToken.trim()
      if (!token) {
        throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '令牌不能为空' })
      }
      const started = Date.now()
      let validated: ValidatedUser
      try {
        validated = await validateToken(token)
      } catch (error) {
        const apiError = toGiteeApiError(error)
        await this.log('account.add', 'failed', `账号添加失败：${apiError.message}`, { errorCode: apiError.code, durationMs: Date.now() - started })
        throw apiError
      }
      if (!validated.login) {
        throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '无法读取 Gitee 用户信息' })
      }
      const existing = this.accounts.find((a) => a.login.toLowerCase() === validated.login.toLowerCase())
      if (existing) {
        return { duplicate: true, existing: { ...existing }, validated }
      }
      const account = createAccountFromValidated(validated, token, options)
      // 若同 id 残留（极端情况），追加后缀避免覆盖
      if (await db.accounts.get(account.id)) {
        account.id = `${account.id}_${uniqueId('x').slice(-4)}`
      }
      registerSecret(token)
      await getSecureStore().set(tokenKey(account.id), token)
      await db.accounts.put({ ...account })
      this.accounts.push(account)
      if (!this.currentAccountId) await this.switchAccount(account.id, true)
      await this.log('account.add', 'success', `添加账号 ${account.login}`, { accountId: account.id, durationMs: Date.now() - started })
      return { duplicate: false, account }
    },
    async updateAccountToken(id: string, rawToken: string): Promise<Account> {
      await this.init()
      const token = rawToken.trim()
      const account = this.accounts.find((a) => a.id === id)
      if (!account) throw new GiteeApiError({ code: 'NOT_FOUND', message: '账号不存在' })
      if (!token) throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '令牌不能为空' })
      const started = Date.now()
      let validated: ValidatedUser
      try {
        validated = await validateToken(token)
      } catch (error) {
        const apiError = toGiteeApiError(error)
        await this.log('account.token.update', 'failed', `更新令牌失败：${apiError.message}`, { accountId: id, errorCode: apiError.code })
        throw apiError
      }
      if (validated.login.toLowerCase() !== account.login.toLowerCase()) {
        throw new GiteeApiError({
          code: 'VALIDATION_ERROR',
          message: `该令牌属于账号 ${validated.login}，与当前账号 ${account.login} 不一致`,
        })
      }
      registerSecret(token)
      await getSecureStore().set(tokenKey(id), token)
      account.name = validated.name ?? account.name
      account.avatarUrl = validated.avatarUrl ?? account.avatarUrl
      account.email = validated.email ?? account.email
      account.htmlUrl = validated.htmlUrl ?? account.htmlUrl
      account.scopes = validated.scopes
      account.status = 'active'
      account.statusMessage = undefined
      account.lastVerifiedAt = new Date().toISOString()
      account.updatedAt = new Date().toISOString()
      account.authMode = 'header'
      account.rateLimitRemaining = validated.rateLimit.remaining
      account.hasToken = true
      await db.accounts.put({ ...account })
      await this.log('account.token.update', 'success', `更新账号 ${account.login} 的令牌`, { accountId: id, durationMs: Date.now() - started })
      return { ...account }
    },
    async updateAccount(id: string, patch: AccountUpdatePatch): Promise<Account> {
      const account = this.accounts.find((a) => a.id === id)
      if (!account) throw new GiteeApiError({ code: 'NOT_FOUND', message: '账号不存在' })
      if (patch.note !== undefined) account.note = patch.note.trim() || undefined
      if (patch.group !== undefined) account.group = patch.group.trim() || undefined
      if (patch.defaultRepoSort !== undefined) account.defaultRepoSort = patch.defaultRepoSort
      if (patch.cacheTtlMinutes !== undefined) {
        account.cacheTtlMinutes = patch.cacheTtlMinutes === null || Number.isNaN(Number(patch.cacheTtlMinutes)) ? undefined : Math.max(0, Number(patch.cacheTtlMinutes))
      }
      if (patch.sortOrder !== undefined) (account as Account & { sortOrder?: number }).sortOrder = patch.sortOrder
      account.updatedAt = new Date().toISOString()
      await db.accounts.put({ ...account })
      await this.log('account.update', 'success', `编辑账号 ${account.note || account.login}`, { accountId: id })
      return { ...account }
    },
    async validateAccount(id: string): Promise<boolean> {
      await this.init()
      const account = this.accounts.find((a) => a.id === id)
      if (!account) return false
      this.validating = { ...this.validating, [id]: true }
      this.lastValidationError = ''
      const started = Date.now()
      try {
        const token = await getSecureStore().get(tokenKey(id))
        if (!token) {
          account.status = 'invalid'
          account.statusMessage = '缺少令牌'
          account.hasToken = false
          account.updatedAt = new Date().toISOString()
          await db.accounts.put({ ...account })
          this.lastValidationError = '缺少令牌'
          await this.log('account.validate', 'failed', `校验账号 ${account.login} 失败：缺少令牌`, { accountId: id, errorCode: 'AUTH_INVALID' })
          return false
        }
        const validated = await validateToken(token)
        account.name = validated.name ?? account.name
        account.avatarUrl = validated.avatarUrl ?? account.avatarUrl
        account.email = validated.email ?? account.email
        account.htmlUrl = validated.htmlUrl ?? account.htmlUrl
        account.scopes = validated.scopes.length ? validated.scopes : account.scopes
        account.status = 'active'
        account.statusMessage = undefined
        account.lastVerifiedAt = new Date().toISOString()
        account.updatedAt = new Date().toISOString()
        account.rateLimitRemaining = validated.rateLimit.remaining
        account.hasToken = true
        await db.accounts.put({ ...account })
        await this.log('account.validate', 'success', `校验账号 ${account.login} 通过`, { accountId: id, durationMs: Date.now() - started })
        return true
      } catch (error) {
        const apiError = toGiteeApiError(error)
        account.status = statusFromError(apiError)
        account.statusMessage = apiError.message
        account.updatedAt = new Date().toISOString()
        if (apiError.rateLimit?.remaining !== undefined) account.rateLimitRemaining = apiError.rateLimit.remaining
        await db.accounts.put({ ...account })
        this.lastValidationError = apiError.message
        await this.log('account.validate', 'failed', `校验账号 ${account.login} 失败：${apiError.message}`, {
          accountId: id,
          errorCode: apiError.code,
          durationMs: Date.now() - started,
        })
        return false
      } finally {
        const next = { ...this.validating }
        delete next[id]
        this.validating = next
      }
    },
    async validateAll(): Promise<{ ok: number; failed: number }> {
      await this.init()
      let ok = 0
      let failed = 0
      for (const account of [...this.accounts]) {
        const passed = await this.validateAccount(account.id)
        if (passed) ok++
        else failed++
      }
      return { ok, failed }
    },
    async switchAccount(id: string, silent = false) {
      if (!this.accounts.some((a) => a.id === id)) return
      if (this.currentAccountId === id && !silent) return
      this.currentAccountId = id
      try {
        localStorage.setItem(CURRENT_ACCOUNT_KEY, id)
      } catch {
        // ignore
      }
      if (!silent) {
        const acc = this.accounts.find((a) => a.id === id)
        await this.log('account.switch', 'success', `切换当前账号为 ${acc?.note || acc?.login || id}`, { accountId: id })
      }
    },
    async removeAccount(id: string, keepLocalRepos = false): Promise<void> {
      await this.init()
      const account = this.accounts.find((a) => a.id === id)
      if (!account) return
      const alias = account.note || account.login
      await this.log('account.remove', 'success', `删除账号 ${alias}`, { accountId: id })
      try {
        await getSecureStore().delete(tokenKey(id))
      } catch {
        // ignore
      }
      await db.transaction('rw', [db.accounts, db.cache, db.favorites, db.fileFavorites, db.recentRepos, db.searchHistory, db.downloads, db.localRepos], async () => {
        await db.accounts.delete(id)
        await db.cache.where('accountId').equals(id).delete()
        await db.favorites.where('accountId').equals(id).delete()
        await db.fileFavorites.where('accountId').equals(id).delete()
        await db.recentRepos.where('accountId').equals(id).delete()
        await db.searchHistory.where('accountId').equals(id).delete()
        await db.downloads.where('accountId').equals(id).delete()
        if (!keepLocalRepos) await db.localRepos.where('accountId').equals(id).delete()
      })
      try {
        const { useFileFavoritesStore } = await import('@/stores/fileFavorites')
        const favStore = useFileFavoritesStore()
        favStore.items = favStore.items.filter((item) => item.accountId !== id)
      } catch {
        // store 尚未激活时忽略
      }
      this.accounts = this.accounts.filter((a) => a.id !== id)
      if (this.currentAccountId === id) {
        const next = this.accounts[0]?.id ?? ''
        this.currentAccountId = next
        try {
          if (next) localStorage.setItem(CURRENT_ACCOUNT_KEY, next)
          else localStorage.removeItem(CURRENT_ACCOUNT_KEY)
        } catch {
          // ignore
        }
      }
    },
    async clearAllTokens(): Promise<void> {
      await this.init()
      const store = getSecureStore()
      for (const account of this.accounts) {
        try {
          await store.delete(tokenKey(account.id))
        } catch {
          // ignore
        }
        account.hasToken = false
        account.status = 'invalid'
        account.statusMessage = '令牌已清除'
        account.updatedAt = new Date().toISOString()
        await db.accounts.put({ ...account })
      }
      await this.log('account.credentials.clear', 'success', '清除全部账号令牌')
    },
    async getAuthContext(accountId?: string): Promise<AuthContext | null> {
      const id = accountId || this.currentAccountId
      if (!id) return null
      const token = await getSecureStore().get(tokenKey(id))
      if (!token) return null
      const account = this.accounts.find((a) => a.id === id)
      registerSecret(token)
      return { accountId: id, token, authMode: account?.authMode ?? 'header', login: account?.login }
    },
    async reloadAccounts() {
      await ensureDbReady()
      const rows = await db.accounts.toArray()
      rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      this.accounts = rows
      await this.hydrateTokenFlags()
      if (!rows.some((a) => a.id === this.currentAccountId)) {
        this.currentAccountId = rows[0]?.id ?? ''
      }
    },
    isRateLimited(error: unknown): boolean {
      return isGiteeApiError(error) && error.code === 'RATE_LIMITED'
    },
  },
})

export type { RateLimitInfo }
