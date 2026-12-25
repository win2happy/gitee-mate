import { defineStore } from 'pinia'

export const GIT_FILE_GROUPS_STORAGE_KEY = 'gitee-mate:git-file-groups:v1'

export interface GitFileGroup {
  id: string
  name: string
}

export interface GitRepoFileGroups {
  groups: GitFileGroup[]
  /** 文件相对路径 -> 分组 id */
  assignments: Record<string, string>
}

export type GitRepoFileGroupsMap = Record<string, GitRepoFileGroups>

const EMPTY_GROUPS: GitFileGroup[] = []

function sanitizeName(name: unknown): string {
  return typeof name === 'string' ? name.trim().slice(0, 40) : ''
}

function loadGroups(): GitRepoFileGroupsMap {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(GIT_FILE_GROUPS_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: GitRepoFileGroupsMap = {}
    for (const [repoId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const entry = value as { groups?: unknown; assignments?: unknown }
      const groups: GitFileGroup[] = []
      const seen = new Set<string>()
      if (Array.isArray(entry.groups)) {
        for (const item of entry.groups) {
          if (!item || typeof item !== 'object') continue
          const id = typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id.trim() : ''
          const name = sanitizeName((item as { name?: unknown }).name)
          if (!id || !name || seen.has(id)) continue
          seen.add(id)
          groups.push({ id, name })
        }
      }
      const assignments: Record<string, string> = {}
      if (entry.assignments && typeof entry.assignments === 'object' && !Array.isArray(entry.assignments)) {
        for (const [filePath, groupId] of Object.entries(entry.assignments as Record<string, unknown>)) {
          if (typeof groupId === 'string' && seen.has(groupId) && filePath) assignments[filePath] = groupId
        }
      }
      if (groups.length) result[repoId] = { groups, assignments }
    }
    return result
  } catch {
    return {}
  }
}

let groupSeq = 0
function newGroupId(): string {
  groupSeq += 1
  return `fg-${Date.now().toString(36)}-${groupSeq.toString(36)}`
}

/**
 * 本地仓库变更文件分组（仅保存在本机 localStorage，不改变 Git 状态）。
 * 用于把暂时不需要提交的本地修改单独放进某个分组，避免误提交。
 */
export const useGitFileGroupsStore = defineStore('gitFileGroups', {
  state: () => ({
    repos: loadGroups() as GitRepoFileGroupsMap,
  }),
  getters: {
    groupsOf(state) {
      return (repoId: string): GitFileGroup[] => state.repos[repoId]?.groups ?? EMPTY_GROUPS
    },
    assignmentsOf(state) {
      return (repoId: string): Record<string, string> => state.repos[repoId]?.assignments ?? {}
    },
    groupIdOf(state) {
      return (repoId: string, filePath: string): string => state.repos[repoId]?.assignments[filePath] ?? ''
    },
  },
  actions: {
    persist() {
      if (typeof localStorage === 'undefined') return
      try {
        localStorage.setItem(GIT_FILE_GROUPS_STORAGE_KEY, JSON.stringify(this.repos))
      } catch {
        // 存储空间不足时忽略，内存状态仍可用
      }
    },
    ensureRepo(repoId: string): GitRepoFileGroups {
      if (!this.repos[repoId]) this.repos[repoId] = { groups: [], assignments: {} }
      return this.repos[repoId]
    },
    addGroup(repoId: string, rawName: string): GitFileGroup {
      const name = sanitizeName(rawName)
      if (!name) throw new Error('group name required')
      const repo = this.ensureRepo(repoId)
      const existing = repo.groups.find((group) => group.name === name)
      if (existing) return existing
      const group: GitFileGroup = { id: newGroupId(), name }
      repo.groups.push(group)
      this.persist()
      return group
    },
    renameGroup(repoId: string, groupId: string, rawName: string): void {
      const name = sanitizeName(rawName)
      if (!name) throw new Error('group name required')
      const repo = this.repos[repoId]
      const group = repo?.groups.find((item) => item.id === groupId)
      if (!repo || !group) return
      group.name = name
      this.persist()
    },
    removeGroup(repoId: string, groupId: string): void {
      const repo = this.repos[repoId]
      if (!repo) return
      repo.groups = repo.groups.filter((group) => group.id !== groupId)
      for (const [filePath, assigned] of Object.entries(repo.assignments)) {
        if (assigned === groupId) delete repo.assignments[filePath]
      }
      if (!repo.groups.length) delete this.repos[repoId]
      this.persist()
    },
    assignFiles(repoId: string, filePaths: string[], groupId: string | null): void {
      const repo = this.ensureRepo(repoId)
      const validGroup = groupId && repo.groups.some((group) => group.id === groupId) ? groupId : null
      for (const filePath of filePaths) {
        if (!filePath) continue
        if (validGroup) repo.assignments[filePath] = validGroup
        else delete repo.assignments[filePath]
      }
      this.persist()
    },
    clearRepo(repoId: string): void {
      if (!this.repos[repoId]) return
      delete this.repos[repoId]
      this.persist()
    },
  },
})
