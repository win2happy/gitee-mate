import { defineStore } from 'pinia'

/**
 * Issue / Pull Request / Release 模块共享的当前仓库选择。
 * 按账号隔离保存在 localStorage；URL 中的 ?repo= 仍为显式来源，缺失时回退到这里。
 */
export const REPO_SCOPE_STORAGE_KEY = 'gitee-mate:repo-scope:v1'

function readPersisted(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(REPO_SCOPE_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, string> = {}
    for (const [accountId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (accountId && typeof value === 'string' && value.trim()) result[accountId] = value.trim()
    }
    return result
  } catch {
    return {}
  }
}

function persist(map: Record<string, string>) {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(REPO_SCOPE_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // 隐私模式或配额受限时忽略持久化失败，内存中的共享状态仍生效
  }
}

export const useRepoScopeStore = defineStore('repoScope', {
  state: () => ({
    selectedByAccount: readPersisted() as Record<string, string>,
  }),
  actions: {
    selected(accountId: string): string {
      return accountId ? this.selectedByAccount[accountId] ?? '' : ''
    },
    select(accountId: string, fullName: string) {
      if (!accountId) return
      const clean = fullName.trim()
      const next = { ...this.selectedByAccount }
      if (clean) next[accountId] = clean
      else delete next[accountId]
      this.selectedByAccount = next
      persist(next)
    },
    clear(accountId: string) {
      this.select(accountId, '')
    },
  },
})
