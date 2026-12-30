import { defineStore } from 'pinia'
import { ElMessageBox } from 'element-plus'
import type {
  GitBlameResult,
  GitBranch,
  GitCommit,
  GitCommitFilter,
  GitIgnoreResult,
  GitRemoteBranch,
  GitRepoOperation,
  GitResult,
  GitStash,
  GitStashFile,
  GitTag,
  GitTaskProgress,
  GitVersionInfo,
  LocalGitStatus,
  LocalRepo,
  LocalRepoInfo,
} from '@/shared/types'
import { db, ensureDbReady } from '@/storage/db'
import { uniqueId } from '@/shared/format'
import { isDesktop } from '@/platform/types'
import {
  cancelGitTask,
  checkGitEnvironment,
  onGitLog,
  onGitProgress,
  runGit,
} from '@/platform/git'
import { useSettingsStore } from './settings'
import { useAccountStore } from './account'
import { useLogStore } from './log'
import { i18n } from '@/i18n'

export interface GitRemoteInfo {
  name: string
  url: string
}

export interface WorkspaceState {
  status?: LocalGitStatus
  statusLoading: boolean
  statusError?: string
  branches?: GitBranch[]
  branchesLoading: boolean
  commits?: GitCommit[]
  commitsLoading: boolean
  remotes?: GitRemoteInfo[]
  remotesLoading: boolean
  remoteBranches?: GitRemoteBranch[]
  remoteBranchesLoading: boolean
  tags?: GitTag[]
  tagsLoading: boolean
  stashes?: GitStash[]
  stashesLoading: boolean
  /** stash ref -> 储藏内文件列表 */
  stashFiles: Record<string, GitStashFile[]>
  stashFilesLoading: Record<string, boolean>
  /** 提交 SHA -> 提交涉及的文件列表 */
  commitFiles: Record<string, GitStashFile[]>
  ignoredFiles?: string[]
  ignoredLoading: boolean
  blame?: GitBlameResult
  blameLoading: boolean
  diffText?: string
  diffLabel?: string
  diffLoading: boolean
  graphText?: string
  graphLoading: boolean
  output?: string
  outputLabel?: string
  outputLoading: boolean
  busy: boolean
  operation?: string
}

export interface CloneParams {
  url: string
  parentDir: string
  repoFullName?: string
  accountId?: string
  branch?: string
  useSsh?: boolean
}

let gitListenersBound = false

function t(key: string, params?: Record<string, unknown>): string {
  return i18n.global.t(key, params ?? {})
}

async function repoNetworkAuth(repo: LocalRepo) {
  const settings = useSettingsStore().settings
  const accountStore = useAccountStore()
  const ctx = repo.accountId ? await accountStore.getAuthContext(repo.accountId) : null
  return {
    login: ctx?.login,
    token: ctx?.token,
    sshKeyPath: settings.sshKeyPath || undefined,
    proxy: settings.gitProxy || undefined,
  }
}

function detectSep(path: string): string {
  return path.includes('\\') ? '\\' : '/'
}

function joinPath(parent: string, child: string): string {
  const sep = detectSep(parent)
  return `${parent.replace(/[\\/]+$/, '')}${sep}${child.replace(/^[\\/]+/, '')}`
}

export function repoNameFromUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '')
  const m = clean.match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/)
  if (m) return m[2]
  const last = clean.split(/[\\/]/).pop() ?? ''
  return last.replace(/\.git$/, '')
}

export function repoFullNameFromUrl(url: string): string {
  const clean = url.trim()
  const m = clean.match(/gitee\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/)
  if (m) return `${m[1]}/${m[2]}`
  return ''
}

function mapGitFailure(result: GitResult, op: string): string {
  const text = `${result.stderr || ''}\n${result.stdout || ''}`.trim()
  if (result.canceled) return t('git.taskCanceled')
  if (result.timedOut) return t('git.timedOut')
  if (/authentication failed|could not read Username|support for password authentication|permission denied|access denied|fatal: Authentication/i.test(text)) {
    return `${t('git.authFailed')}${text ? `：${text.split('\n').slice(-2).join(' ').slice(0, 200)}` : ''}`
  }
  if (/CONFLICT|conflict.*merge|Automatic merge failed|Merge conflict/i.test(text)) {
    return `${t('git.conflictHint')}${text ? `：${text.split('\n')[0].slice(0, 200)}` : ''}`
  }
  if (/not a git repository/i.test(text)) return t('git.notGitRepo')
  if (/Please tell me who you are|unable to auto-detect email address/i.test(text)) return t('git.userNotConfigured')
  if (/No such remote|does not appear to be a git repository/i.test(text)) return text.split('\n')[0].slice(0, 200)
  const summary = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' | ')
  return summary ? `${t('git.operationFailed')}（${op}）：${summary.slice(0, 300)}` : t('git.operationFailed')
}

function parseJson<T>(text: string, fallback: T): T {
  try {
    if (!text) return fallback
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

export const useLocalGitStore = defineStore('localGit', {
  state: () => ({
    initialized: false,
    localRepos: [] as LocalRepo[],
    selectedId: '',
    env: null as GitVersionInfo | null,
    envLoading: false,
    clone: {
      taskId: '',
      running: false,
      text: '',
      percent: 0,
      canceling: false,
    },
    commitTask: {
      taskId: '',
      repoId: '',
      canceling: false,
    },
    linking: false,
    workspaces: {} as Record<string, WorkspaceState>,
  }),
  getters: {
    selectedRepo(state): LocalRepo | null {
      return state.localRepos.find((r) => r.id === state.selectedId) ?? null
    },
    selectedWorkspace(state): WorkspaceState | null {
      return state.selectedId ? state.workspaces[state.selectedId] ?? null : null
    },
    desktopAvailable(): boolean {
      return isDesktop()
    },
  },
  actions: {
    ensureWorkspace(id: string): WorkspaceState {
      if (!this.workspaces[id]) {
        this.workspaces[id] = {
          statusLoading: false,
          branchesLoading: false,
          commitsLoading: false,
          remotesLoading: false,
          remoteBranchesLoading: false,
          tagsLoading: false,
          stashesLoading: false,
          stashFiles: {},
          stashFilesLoading: {},
          commitFiles: {},
          ignoredLoading: false,
          blameLoading: false,
          diffLoading: false,
          graphLoading: false,
          outputLoading: false,
          busy: false,
        }
      }
      return this.workspaces[id]
    },
    bindListeners() {
      if (gitListenersBound || !isDesktop()) return
      gitListenersBound = true
      onGitProgress((payload: GitTaskProgress) => {
        if (this.clone.taskId && payload.taskId === this.clone.taskId) {
          this.clone.text = `${this.clone.text}${payload.text}`.slice(-8000)
          const matches = Array.from(this.clone.text.matchAll(/(\d{1,3})%/g))
          if (matches.length) {
            const last = Number(matches[matches.length - 1][1])
            if (Number.isFinite(last)) this.clone.percent = Math.max(0, Math.min(100, last))
          }
        }
      })
      onGitLog((payload) => {
        void useLogStore().logGit(payload)
      })
    },
    async init() {
      if (this.initialized) return
      await ensureDbReady()
      this.bindListeners()
      await this.reloadRepos()
      this.initialized = true
      if (isDesktop()) void this.checkEnv()
    },
    async reloadRepos() {
      const rows = await db.localRepos.toArray()
      rows.sort((a, b) => {
        const ta = a.lastOpenedAt || a.linkedAt
        const tb = b.lastOpenedAt || b.linkedAt
        return ta < tb ? 1 : -1
      })
      this.localRepos = rows
      if (this.selectedId && !rows.some((r) => r.id === this.selectedId)) this.selectedId = ''
      if (!this.selectedId && rows.length) this.selectedId = rows[0].id
    },
    async checkEnv() {
      this.envLoading = true
      try {
        this.env = await checkGitEnvironment(useSettingsStore().settings.gitPath || 'git')
      } finally {
        this.envLoading = false
      }
      return this.env
    },
    async runChecked(op: string, params: Record<string, unknown>): Promise<GitResult> {
      const result = await runGit(op, params)
      if (result.code !== 0 || result.canceled || result.timedOut) {
        throw new Error(mapGitFailure(result, op))
      }
      return result
    },
    async logOp(action: string, result: 'success' | 'failed' | 'canceled', message: string, repo?: LocalRepo | null, errorCode?: string) {
      try {
        await useLogStore().logOperation({
          module: 'git',
          action,
          result,
          message,
          accountId: repo?.accountId || undefined,
          errorCode,
          context: repo ? { localPath: repo.localPath, repoFullName: repo.repoFullName } : undefined,
        })
      } catch {
        // ignore
      }
    },
    async select(id: string) {
      this.selectedId = id
      const repo = this.localRepos.find((r) => r.id === id)
      if (repo) {
        repo.lastOpenedAt = new Date().toISOString()
        await db.localRepos.put({ ...repo })
      }
      if (repo) await this.refreshWorkspace(id)
    },
    async linkExisting(path: string): Promise<LocalRepo> {
      await this.init()
      this.linking = true
      try {
        await this.logOp('git.open', 'success', `读取本地仓库：${path}`, null)
        const result = await this.runChecked('open', { path })
        const info = parseJson<LocalRepoInfo | null>(result.stdout, null)
        if (!info || !info.path) throw new Error(t('git.linkNotGit'))
        const existing = this.localRepos.find((r) => r.localPath.toLowerCase() === info.path.toLowerCase())
        const accountStore = useAccountStore()
        const repoFullName = (info.remoteUrl ? repoFullNameFromUrl(info.remoteUrl) : '') || path.split(/[\\/]/).filter(Boolean).pop() || 'local'
        const now = new Date().toISOString()
        const repo: LocalRepo = existing ?? {
          id: uniqueId('lr'),
          accountId: accountStore.currentAccountId || '',
          repoFullName,
          localPath: info.path,
          linkedAt: now,
        }
        repo.remoteUrl = info.remoteUrl || repo.remoteUrl
        repo.defaultBranch = info.branch || repo.defaultBranch
        repo.currentBranch = info.branch || repo.currentBranch
        repo.userName = info.userName
        repo.userEmail = info.userEmail
        repo.lastOpenedAt = now
        repo.gitVersion = this.env?.gitVersion
        await db.localRepos.put({ ...repo })
        if (existing) {
          const idx = this.localRepos.findIndex((r) => r.id === repo.id)
          if (idx >= 0) this.localRepos[idx] = repo
        } else {
          this.localRepos.unshift(repo)
        }
        this.selectedId = repo.id
        await this.refreshWorkspace(repo.id)
        await this.logOp('git.link', 'success', `关联本地仓库：${repo.repoFullName}`, repo)
        return repo
      } catch (error) {
        await this.logOp('git.link', 'failed', `关联本地仓库失败：${path}`, null, 'GIT_LINK_FAILED')
        throw error
      } finally {
        this.linking = false
      }
    },
    async unlink(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      try {
        await ElMessageBox.confirm(t('git.unlinkConfirm', { name: repo.repoFullName }), t('common.confirmTitle'), {
          type: 'warning',
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
        })
      } catch {
        return
      }
      await db.localRepos.delete(id)
      this.localRepos = this.localRepos.filter((r) => r.id !== id)
      delete this.workspaces[id]
      if (this.selectedId === id) {
        this.selectedId = this.localRepos[0]?.id ?? ''
        if (this.selectedId) void this.refreshWorkspace(this.selectedId)
      }
      await this.logOp('git.unlink', 'success', `解除本地仓库关联：${repo.repoFullName}`, repo)
    },
    async cloneRepo(params: CloneParams): Promise<LocalRepo> {
      await this.init()
      const settingsStore = useSettingsStore()
      const settings = settingsStore.settings
      const url = params.url.trim()
      if (!/^(https:\/\/|git@|ssh:\/\/)/.test(url)) throw new Error(t('git.cloneNeedUrl'))
      const repoName = repoNameFromUrl(url)
      if (!repoName) throw new Error(t('git.cloneNeedUrl'))
      const targetPath = joinPath(params.parentDir, repoName)
      const taskId = uniqueId('clone')
      this.clone = { taskId, running: true, text: '', percent: 0, canceling: false }
      const accountStore = useAccountStore()
      const accountId = params.accountId || accountStore.currentAccountId || ''
      const isHttps = url.startsWith('https://')
      let login: string | undefined
      let token: string | undefined
      if (isHttps && accountId) {
        const ctx = await accountStore.getAuthContext(accountId)
        login = ctx?.login
        token = ctx?.token
      }
      try {
        const result = await runGit('clone', {
          taskId,
          url,
          targetPath,
          branch: params.branch?.trim() || undefined,
          login,
          token,
          sshKeyPath: settings.sshKeyPath || undefined,
          proxy: settings.gitProxy || undefined,
        })
        if (result.code !== 0 || result.canceled || result.timedOut) {
          throw new Error(mapGitFailure(result, 'clone'))
        }
        const info = parseJson<Partial<LocalRepoInfo>>(result.stdout, {})
        const now = new Date().toISOString()
        const repo: LocalRepo = {
          id: uniqueId('lr'),
          accountId,
          repoFullName: params.repoFullName || repoFullNameFromUrl(url) || repoName,
          localPath: info.path || targetPath,
          remoteUrl: info.remoteUrl || url,
          defaultBranch: info.branch || params.branch,
          currentBranch: info.branch || params.branch,
          linkedAt: now,
          lastOpenedAt: now,
          gitVersion: this.env?.gitVersion,
          userName: info.userName,
          userEmail: info.userEmail,
        }
        await db.localRepos.put({ ...repo })
        this.localRepos.unshift(repo)
        this.selectedId = repo.id
        this.clone.percent = 100
        await this.refreshWorkspace(repo.id)
        await this.logOp('git.clone', 'success', `克隆仓库到 ${repo.localPath}`, repo)
        return repo
      } catch (error) {
        await this.logOp('git.clone', resultCanceled(error) ? 'canceled' : 'failed', `克隆仓库失败：${url}：${(error as Error).message}`, null, 'GIT_CLONE_FAILED')
        throw error
      } finally {
        this.clone.running = false
        setTimeout(() => {
          if (!this.clone.running && this.clone.percent >= 100) this.clone = { taskId: '', running: false, text: '', percent: 0, canceling: false }
        }, 800)
      }
    },
    async cancelClone() {
      if (!this.clone.running || !this.clone.taskId) return
      this.clone.canceling = true
      await cancelGitTask(this.clone.taskId)
    },
    async refreshStatus(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.statusLoading = true
      ws.statusError = undefined
      try {
        const result = await runGit('status', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'status'))
        const status = parseJson<LocalGitStatus | null>(result.stdout, null)
        if (!status) throw new Error(t('git.statusFailed'))
        ws.status = status
      } catch (error) {
        ws.statusError = error instanceof Error ? error.message : String(error)
      } finally {
        ws.statusLoading = false
      }
    },
    async refreshBranches(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.branchesLoading = true
      try {
        const result = await runGit('branches', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'branches'))
        ws.branches = parseJson<GitBranch[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.branchesLoading = false
      }
    },
    async refreshCommits(id: string, limit = 60, filters: GitCommitFilter = {}) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.commitsLoading = true
      try {
        const result = await runGit('commits', {
          path: repo.localPath,
          limit,
          author: filters.author?.trim() || undefined,
          keyword: filters.keyword?.trim() || undefined,
          filePath: filters.path?.trim() || undefined,
        })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'commits'))
        ws.commits = parseJson<GitCommit[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.commitsLoading = false
      }
    },
    async refreshRemotes(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.remotesLoading = true
      try {
        const result = await runGit('remotes', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'remotes'))
        ws.remotes = parseJson<GitRemoteInfo[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.remotesLoading = false
      }
    },
    async refreshRemoteBranches(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.remoteBranchesLoading = true
      try {
        const result = await runGit('remoteBranches', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'remoteBranches'))
        ws.remoteBranches = parseJson<GitRemoteBranch[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.remoteBranchesLoading = false
      }
    },
    async refreshTags(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.tagsLoading = true
      try {
        const result = await runGit('tags', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'tags'))
        ws.tags = parseJson<GitTag[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.tagsLoading = false
      }
    },
    async refreshIgnored(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.ignoredLoading = true
      try {
        const result = await runGit('ignoredFiles', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'ignoredFiles'))
        ws.ignoredFiles = parseJson<string[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.ignoredLoading = false
      }
    },
    async loadCommitFiles(id: string, sha: string) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      try {
        const result = await runGit('commitFiles', { path: repo.localPath, sha })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'commitFiles'))
        ws.commitFiles[sha] = parseJson<GitStashFile[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
        ws.commitFiles[sha] = []
      }
    },
    async loadBlame(id: string, params: { sha?: string; file: string }) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.blameLoading = true
      ws.blame = undefined
      try {
        const result = await runGit('blame', { path: repo.localPath, rev: params.sha || undefined, file: params.file })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'blame'))
        ws.blame = parseJson<GitBlameResult | null>(result.stdout, null) ?? undefined
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
        ws.blame = undefined
        throw error
      } finally {
        ws.blameLoading = false
      }
    },
    async refreshStashes(id: string) {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) return
      const ws = this.ensureWorkspace(id)
      ws.stashesLoading = true
      try {
        const result = await runGit('stashes', { path: repo.localPath })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'stashes'))
        ws.stashes = parseJson<GitStash[]>(result.stdout, [])
        // 引用编号会随储藏/弹出/删除发生偏移，刷新时清空已缓存的储藏文件列表
        ws.stashFiles = {}
        ws.stashFilesLoading = {}
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
      } finally {
        ws.stashesLoading = false
      }
    },
    async loadStashFiles(id: string, ref: string) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.stashFilesLoading[ref] = true
      try {
        const result = await runGit('stashFiles', { path: repo.localPath, ref })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'stashFiles'))
        ws.stashFiles[ref] = parseJson<GitStashFile[]>(result.stdout, [])
      } catch (error) {
        ws.output = error instanceof Error ? error.message : String(error)
        ws.stashFiles[ref] = []
      } finally {
        ws.stashFilesLoading[ref] = false
      }
    },
    async refreshWorkspace(id: string) {
      if (!isDesktop()) return
      this.ensureWorkspace(id)
      await Promise.all([
        this.refreshStatus(id),
        this.refreshBranches(id),
        this.refreshCommits(id),
        this.refreshRemotes(id),
        this.refreshRemoteBranches(id),
        this.refreshTags(id),
        this.refreshStashes(id),
      ])
      const ws = this.workspaces[id]
      if (ws?.status?.branch) {
        const repo = this.localRepos.find((r) => r.id === id)
        if (repo && repo.currentBranch !== ws.status.branch) {
          repo.currentBranch = ws.status.branch
          void db.localRepos.put({ ...repo })
        }
      }
    },
    async refreshAllStatuses() {
      await Promise.all(this.localRepos.map((repo) => this.refreshStatus(repo.id)))
    },
    async runMutation(id: string, operation: string, fn: () => Promise<GitResult>, opts: { refresh?: boolean; refreshOnError?: boolean } = {}): Promise<GitResult> {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) throw new Error(t('git.notGitRepo'))
      const ws = this.ensureWorkspace(id)
      ws.busy = true
      ws.operation = operation
      try {
        const result = await fn()
        if (result.code !== 0 || result.canceled || result.timedOut) {
          throw new Error(mapGitFailure(result, operation))
        }
        ws.output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
        ws.outputLabel = `git ${operation}`
        if (opts.refresh !== false) {
          await Promise.all([
            this.refreshStatus(id),
            this.refreshBranches(id),
            this.refreshCommits(id),
            this.refreshRemotes(id),
            this.refreshRemoteBranches(id),
            this.refreshTags(id),
            this.refreshStashes(id),
          ])
        }
        await this.logOp(`git.${operation}`, 'success', `${operation} 成功（${repo.repoFullName}）`, repo)
        return result
      } catch (error) {
        // 弹出/应用储藏失败（如产生合并冲突）时工作区已发生变化，需要刷新状态让用户看到冲突文件
        if (opts.refreshOnError) {
          await Promise.all([this.refreshStatus(id), this.refreshBranches(id), this.refreshStashes(id), this.refreshRemoteBranches(id)]).catch(() => undefined)
        }
        await this.logOp(`git.${operation}`, 'failed', `${operation} 失败（${repo.repoFullName}）：${(error as Error).message}`, repo, 'GIT_OPERATION_FAILED')
        throw error
      } finally {
        ws.busy = false
        ws.operation = undefined
      }
    },
    async stage(id: string, files: string[]) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'add', () => runGit('stage', { path: repo.localPath, files }))
    },
    /** 将未跟踪文件加入 Git 跟踪（git add，进入已暂存列表） */
    async track(id: string, files: string[]) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'add', () => runGit('stage', { path: repo.localPath, files }))
    },
    async unstage(id: string, files: string[]) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'reset', () => runGit('unstage', { path: repo.localPath, files }))
    },
    async discard(id: string, files: string[], untracked: string[] = []) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.busy = true
      ws.operation = 'discard'
      try {
        const result = await runGit('discard', { path: repo.localPath, files, untracked })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'discard'))
        ws.output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
        await this.refreshStatus(id)
        await this.logOp('git.discard', 'success', `丢弃修改（${repo.repoFullName}）`, repo)
      } catch (error) {
        await this.logOp('git.discard', 'failed', `丢弃修改失败：${(error as Error).message}`, repo, 'GIT_DISCARD_FAILED')
        throw error
      } finally {
        ws.busy = false
        ws.operation = undefined
      }
    },
    async commit(
      id: string,
      message: string,
      amend = false,
      noEdit = false,
      options: { noVerify?: boolean; allowEmpty?: boolean; signoff?: boolean } = {},
    ) {
      const repo = this.repoOrThrow(id)
      if (!amend && !noEdit && !message.trim()) throw new Error(t('git.commitNeedMessage'))
      const taskId = uniqueId('commit')
      this.commitTask = { taskId, repoId: id, canceling: false }
      try {
        await this.runMutation(id, 'commit', () =>
          runGit('commit', { path: repo.localPath, message: message.trim(), amend, noEdit, taskId, options }),
        )
      } finally {
        if (this.commitTask.taskId === taskId) this.commitTask = { taskId: '', repoId: '', canceling: false }
      }
    },
    async cancelCommit() {
      if (!this.commitTask.taskId || this.commitTask.canceling) return
      this.commitTask.canceling = true
      await cancelGitTask(this.commitTask.taskId)
    },
    async reset(id: string, sha: string, mode: 'soft' | 'mixed' | 'hard' = 'mixed') {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'reset', () => runGit('reset', { path: repo.localPath, sha, mode }))
    },
    async revert(id: string, sha: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'revert', () => runGit('revert', { path: repo.localPath, sha }), { refreshOnError: true })
    },
    async cherryPick(id: string, sha: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'cherry-pick', () => runGit('cherryPick', { path: repo.localPath, sha }), { refreshOnError: true })
    },
    async operationAction(id: string, operation: GitRepoOperation, action: 'abort' | 'continue') {
      const repo = this.repoOrThrow(id)
      if (!operation) return
      const base =
        operation === 'merge'
          ? 'merge'
          : operation === 'rebase'
            ? 'rebase'
            : operation === 'cherry-pick'
              ? 'cherryPick'
              : 'revert'
      if (action === 'continue' && operation === 'merge') return
      const op = `${base}${action === 'abort' ? 'Abort' : 'Continue'}`
      await this.runMutation(id, op, () => runGit(op, { path: repo.localPath }), { refreshOnError: true })
    },
    async resolveConflict(id: string, file: string, strategy: 'ours' | 'theirs') {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'checkout', () => runGit('resolveConflict', { path: repo.localPath, file, strategy }))
    },
    async removeTracked(id: string, files: string[]) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'rm', () => runGit('removeTracked', { path: repo.localPath, files }))
    },
    async applyHunk(id: string, params: { file: string; hunkIndex: number; mode: 'stage' | 'unstage' | 'discard' }) {
      const repo = this.repoOrThrow(id)
      const op = params.mode === 'stage' ? 'apply-cached' : params.mode === 'unstage' ? 'apply-uncache' : 'apply-reverse'
      await this.runMutation(id, op, () => runGit('applyHunk', { path: repo.localPath, ...params }))
    },
    /** 储藏当前工作区修改（git stash push） */
    async stashPush(id: string, opts: { message?: string; includeUntracked?: boolean; files?: string[] } = {}) {
      const repo = this.repoOrThrow(id)
      return this.runMutation(id, 'stash', () =>
        runGit('stashPush', {
          path: repo.localPath,
          message: opts.message?.trim() || undefined,
          includeUntracked: !!opts.includeUntracked,
          files: opts.files && opts.files.length ? opts.files : undefined,
        }),
      )
    },
    /** 弹出储藏并应用到工作区（git stash pop，成功后移除该条储藏） */
    async stashPop(id: string, ref = 'stash@{0}') {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'stash-pop', () => runGit('stashPop', { path: repo.localPath, ref }), { refreshOnError: true })
    },
    /** 应用储藏但保留储藏记录（git stash apply） */
    async stashApply(id: string, ref = 'stash@{0}') {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'stash-apply', () => runGit('stashApply', { path: repo.localPath, ref }), { refreshOnError: true })
    },
    /** 删除指定储藏（git stash drop） */
    async stashDrop(id: string, ref = 'stash@{0}') {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'stash-drop', () => runGit('stashDrop', { path: repo.localPath, ref }))
    },
    /** 从某条储藏中只恢复指定文件到工作区（不应用其他文件、不移除储藏） */
    async restoreStashFile(id: string, ref: string, file: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(
        id,
        'stash-restore-file',
        () => runGit('restoreStashFile', { path: repo.localPath, ref, file }),
        { refreshOnError: true },
      )
    },
    async stashClear(id: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'stash-clear', () => runGit('stashClear', { path: repo.localPath }))
    },
    async fetchRemote(id: string, remote?: string) {
      const repo = this.repoOrThrow(id)
      const auth = await repoNetworkAuth(repo)
      await this.runMutation(id, 'fetch', () =>
        runGit('fetch', { path: repo.localPath, remote: remote?.trim() || undefined, ...auth }),
      )
    },
    async pull(id: string, remote: string, branch: string) {
      const repo = this.repoOrThrow(id)
      const auth = await repoNetworkAuth(repo)
      await this.runMutation(id, 'pull', () => runGit('pull', { path: repo.localPath, remote, branch, ...auth }), {
        refreshOnError: true,
      })
    },
    async push(id: string, remote: string, branch: string, force = false, setUpstream = false) {
      const repo = this.repoOrThrow(id)
      const auth = await repoNetworkAuth(repo)
      await this.runMutation(id, 'push', () =>
        runGit('push', { path: repo.localPath, remote, branch, force, setUpstream, ...auth }),
      )
    },
    async checkout(id: string, branch: string, create = false) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'checkout', () => runGit('checkout', { path: repo.localPath, branch, create }))
    },
    async checkoutRemote(id: string, remoteBranch: string, localName?: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'checkout', () =>
        runGit('checkoutRemote', { path: repo.localPath, remoteBranch, local: localName }),
      )
    },
    async tagCreate(id: string, params: { name: string; ref?: string; message?: string }) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'tag', () => runGit('tagCreate', { path: repo.localPath, ...params }))
    },
    async tagDelete(id: string, name: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'tag-delete', () => runGit('tagDelete', { path: repo.localPath, name }))
    },
    async tagPush(id: string, name: string, remote = 'origin') {
      const repo = this.repoOrThrow(id)
      const auth = await repoNetworkAuth(repo)
      await this.runMutation(id, 'tag-push', () => runGit('tagPush', { path: repo.localPath, name, remote, ...auth }))
    },
    async deleteBranch(id: string, branch: string, force = false) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'branch-delete', () => runGit('deleteBranch', { path: repo.localPath, branch, force }))
    },
    async merge(id: string, branch: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'merge', () => runGit('merge', { path: repo.localPath, branch }), { refreshOnError: true })
    },
    async rebase(id: string, branch: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'rebase', () => runGit('rebase', { path: repo.localPath, branch }), { refreshOnError: true })
    },
    async loadDiff(
      id: string,
      mode: 'worktree' | 'staged' | 'commit' | 'stash' | 'compare',
      opts: { file?: string; sha?: string; stash?: string; base?: string; compare?: string } = {},
    ) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.diffLoading = true
      ws.diffLabel =
        mode === 'worktree'
          ? t('git.diffWorktree')
          : mode === 'staged'
            ? t('git.diffStaged')
            : mode === 'stash'
              ? `${t('git.diffStash')} ${opts.stash || ''}`
              : mode === 'compare'
                ? `${t('git.diffCompare')} ${opts.base || ''} → ${opts.compare || ''}`
                : `${t('git.diffCommit')} ${opts.sha ? opts.sha.slice(0, 7) : ''}`
      try {
        const result = await runGit('diff', {
          path: repo.localPath,
          mode,
          file: opts.file,
          sha: opts.sha,
          stash: opts.stash,
          base: opts.base,
          compare: opts.compare,
        })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'diff'))
        ws.diffText = result.stdout
      } catch (error) {
        ws.diffText = ''
        throw error
      } finally {
        ws.diffLoading = false
      }
    },
    async loadGraph(id: string) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.graphLoading = true
      try {
        const result = await runGit('graph', { path: repo.localPath, limit: 80 })
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'log'))
        ws.graphText = result.stdout
      } finally {
        ws.graphLoading = false
      }
    },
    async setRemoteUrl(id: string, remoteName: string, url: string) {
      const repo = this.repoOrThrow(id)
      if (!url.trim()) throw new Error(t('git.remoteUrlRequired'))
      await this.runMutation(id, 'remote-set-url', () => runGit('remoteSet', { path: repo.localPath, name: remoteName, url: url.trim() }), { refresh: false })
      repo.remoteUrl = url.trim()
      await db.localRepos.put({ ...repo })
      await this.refreshRemotes(id)
    },
    async addRemote(id: string, name: string, url: string) {
      const repo = this.repoOrThrow(id)
      if (!name.trim() || !url.trim()) throw new Error(t('git.remoteRequired'))
      await this.runMutation(id, 'remote-add', () => runGit('remoteAdd', { path: repo.localPath, name: name.trim(), url: url.trim() }))
    },
    async removeRemote(id: string, name: string) {
      const repo = this.repoOrThrow(id)
      await this.runMutation(id, 'remote-remove', () => runGit('remoteRemove', { path: repo.localPath, name }))
    },
    async ignorePath(id: string, params: { file: string; directory?: boolean; local?: boolean }): Promise<GitIgnoreResult> {
      const repo = this.repoOrThrow(id)
      const result = await this.runMutation(id, 'ignore', () => runGit('ignorePath', { path: repo.localPath, ...params }))
      return parseJson<GitIgnoreResult>(result.stdout, { pattern: '', file: '', added: false })
    },
    async refreshIgnoredFiles(id: string) {
      await this.refreshIgnored(id)
    },
    async runGc(id: string) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.outputLoading = true
      try {
        await this.runMutation(id, 'gc', () => runGit('gc', { path: repo.localPath }))
        ws.outputLabel = 'git gc'
      } finally {
        ws.outputLoading = false
      }
    },
    async runFsck(id: string) {
      const repo = this.repoOrThrow(id)
      const ws = this.ensureWorkspace(id)
      ws.outputLoading = true
      try {
        const result = await runGit('fsck', { path: repo.localPath })
        ws.output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
        ws.outputLabel = 'git fsck'
        if (result.code !== 0) throw new Error(mapGitFailure(result, 'fsck'))
      } finally {
        ws.outputLoading = false
      }
    },
    repoOrThrow(id: string): LocalRepo {
      const repo = this.localRepos.find((r) => r.id === id)
      if (!repo) throw new Error(t('git.notGitRepo'))
      return repo
    },
  },
})

function resultCanceled(error: unknown): boolean {
  return error instanceof Error && /cancel|取消/i.test(error.message)
}
