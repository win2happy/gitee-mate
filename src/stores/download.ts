import { defineStore } from 'pinia'
import { ElMessageBox } from 'element-plus'
import type { DownloadProgressEvent, DownloadTask } from '@/shared/types'
import { db, ensureDbReady } from '@/storage/db'
import { uniqueId, basename, formatBytes } from '@/shared/format'
import { isRiskyFile, sanitizeFileName } from '@/shared/redact'
import { isGiteeApiError, toGiteeApiError } from '@/shared/errors'
import {
  cancelDownload,
  getDefaultDownloadDir,
  onDesktopDownloadProgress,
  pauseDownload,
  pickTargetPath,
  resumeDownload,
  startDownload,
  type DownloadHandlers,
  type StartDownloadPayload,
} from '@/platform/downloader'
import { desktopBridge } from '@/platform/types'
import { useAccountStore } from './account'
import { useSettingsStore } from './settings'
import { useUiStore } from './ui'
import { useLogStore } from './log'
import { i18n } from '@/i18n'

export interface EnqueueDownloadOptions {
  url: string
  fileName: string
  accountId?: string
  repoFullName?: string
  sourceType: DownloadTask['sourceType']
  version?: string
  displayName?: string
  needsAuth?: boolean
  targetPath?: string
  explicitPath?: boolean
}

const webPausedIds = new Set<string>()
let desktopListenerBound = false
let initPromise: Promise<void> | null = null

function t(key: string, params?: Record<string, unknown>): string {
  return i18n.global.t(key, params ?? {})
}

export const useDownloadStore = defineStore('download', {
  state: () => ({
    tasks: [] as DownloadTask[],
    initialized: false,
    starting: {} as Record<string, boolean>,
  }),
  getters: {
    activeTasks(state): DownloadTask[] {
      return state.tasks.filter((t) => t.status === 'downloading' || t.status === 'queued')
    },
    activeCount(): number {
      return this.activeTasks.length
    },
    pausedTasks(state): DownloadTask[] {
      return state.tasks.filter((t) => t.status === 'paused')
    },
    sortedTasks(state): DownloadTask[] {
      const activeRank: Record<string, number> = { downloading: 0, queued: 1, paused: 2, failed: 3, success: 4, canceled: 5 }
      return [...state.tasks].sort((a, b) => {
        const rank = (activeRank[a.status] ?? 9) - (activeRank[b.status] ?? 9)
        if (rank !== 0) return rank
        return a.createdAt < b.createdAt ? 1 : -1
      })
    },
  },
  actions: {
    async init() {
      if (this.initialized) return
      if (initPromise) return initPromise
      initPromise = this.doInit()
      try {
        await initPromise
      } finally {
        initPromise = null
      }
    },
    async doInit() {
      await ensureDbReady()
      if (!desktopListenerBound && desktopBridge()) {
        desktopListenerBound = true
        onDesktopDownloadProgress((event) => {
          void this.applyEvent(event)
        })
      }
      const rows = await db.downloads.toArray()
      rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      const settings = useSettingsStore()
      for (const task of rows) {
        if (task.status === 'downloading' || task.status === 'queued') {
          task.status = 'paused'
          task.speed = 0
          task.errorCode = undefined
          task.errorMessage = '应用重启后任务中断，可继续下载'
          task.updatedAt = new Date().toISOString()
          await db.downloads.put({ ...task })
        }
      }
      this.tasks = rows
      this.initialized = true
      if (settings.settings.autoResumeDownloads) {
        for (const task of rows.filter((item) => item.status === 'paused')) {
          try {
            await this.resumeTask(task.id, true)
          } catch {
            // 自动恢复失败时保持暂停状态
          }
        }
      }
      this.pump()
    },
    async reloadFromDb() {
      const rows = await db.downloads.toArray()
      rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      this.tasks = rows
    },
    async persist(task: DownloadTask) {
      try {
        await db.downloads.put({ ...task })
      } catch {
        // ignore persistence failure
      }
    },
    async log(action: string, result: 'success' | 'failed' | 'canceled', message: string, task?: DownloadTask, extra: { errorCode?: string } = {}) {
      try {
        await useLogStore().logOperation({
          module: 'download',
          action,
          result,
          message,
          accountId: task?.accountId,
          errorCode: extra.errorCode,
          context: task ? { taskId: task.id, fileName: task.fileName, repo: task.repoFullName, sourceType: task.sourceType } : undefined,
        })
      } catch {
        // ignore
      }
    },
    async resolveTarget(fileName: string, explicitProvided?: boolean): Promise<{ targetPath: string; explicitPath: boolean } | null> {
      const settings = useSettingsStore()
      const bridge = desktopBridge()
      if (!bridge) return { targetPath: fileName, explicitPath: false }
      if (explicitProvided) return { targetPath: fileName, explicitPath: true }
      if (settings.settings.askDownloadPath || !settings.settings.downloadDir) {
        const chosen = await pickTargetPath(fileName, settings.settings.downloadDir || undefined)
        if (!chosen) return null
        return { targetPath: chosen, explicitPath: true }
      }
      const dir = (settings.settings.downloadDir || (await getDefaultDownloadDir())).replace(/[\\/]+$/, '')
      const sep = dir.includes('\\') ? '\\' : '/'
      return { targetPath: `${dir}${sep}${fileName}`, explicitPath: false }
    },
    async confirmRisky(fileName: string): Promise<boolean> {
      if (!isRiskyFile(fileName)) return true
      try {
        await ElMessageBox.confirm(t('download.riskConfirm', { name: fileName }), t('download.riskConfirmTitle'), {
          type: 'warning',
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
        })
        return true
      } catch {
        return false
      }
    },
    async enqueue(options: EnqueueDownloadOptions): Promise<DownloadTask | null> {
      await this.init()
      const ui = useUiStore()
      const safeName = sanitizeFileName(options.fileName || 'download.bin')
      if (!(await this.confirmRisky(safeName))) return null
      let targetPath = options.targetPath ?? ''
      let explicitPath = options.explicitPath ?? false
      if (!targetPath) {
        const resolved = await this.resolveTarget(safeName, false)
        if (!resolved) return null
        targetPath = resolved.targetPath
        explicitPath = resolved.explicitPath
      }
      const now = new Date().toISOString()
      const task: DownloadTask = {
        id: uniqueId('dl'),
        accountId: options.accountId,
        repoFullName: options.repoFullName,
        sourceType: options.sourceType,
        url: options.url,
        fileName: safeName,
        targetPath,
        downloadedBytes: 0,
        status: 'queued',
        supportsRange: false,
        createdAt: now,
        updatedAt: now,
        version: options.version,
        displayName: options.displayName,
        needsAuth: options.needsAuth,
        risky: isRiskyFile(safeName),
        via: desktopBridge() ? 'desktop' : 'web',
      }
      await this.persist(task)
      this.tasks.unshift(task)
      await this.log('download.create', 'success', `创建下载任务：${safeName}`, task)
      ui.info(t('download.started', { name: safeName }))
      this.pump()
      return task
    },
    async buildPayload(task: DownloadTask): Promise<StartDownloadPayload> {
      let auth: StartDownloadPayload['auth']
      if (task.needsAuth) {
        const ctx = await useAccountStore().getAuthContext(task.accountId)
        if (!ctx) {
          throw toGiteeApiError({ code: 'AUTH_INVALID', name: 'GiteeApiError', message: '缺少用于下载的账号令牌' })
        }
        auth = { token: ctx.token, mode: ctx.authMode, login: ctx.login }
      }
      return {
        id: task.id,
        url: task.url,
        fileName: task.fileName,
        targetPath: task.targetPath,
        accountId: task.accountId,
        repoFullName: task.repoFullName,
        sourceType: task.sourceType,
        version: task.version,
        displayName: task.displayName,
        needsAuth: task.needsAuth,
        auth,
        explicitPath: true,
      }
    },
    webHandlers(): DownloadHandlers {
      return {
        onProgress: (event) => {
          void this.applyEvent(event)
        },
        onDone: (event) => {
          webPausedIds.delete(event.id)
          void this.applyEvent({ ...event, status: 'success' })
        },
        onError: (event) => {
          webPausedIds.delete(event.id)
          void this.applyEvent({ ...event, status: 'failed' })
        },
        onPaused: (event) => {
          const paused = webPausedIds.delete(event.id)
          void this.applyEvent({ ...event, status: paused ? 'paused' : 'canceled', errorCode: paused ? undefined : 'CANCELLED', errorMessage: paused ? '已暂停' : '已取消' })
        },
      }
    },
    pump() {
      const settings = useSettingsStore()
      const max = Math.max(1, Math.min(5, settings.settings.concurrentDownloads || 2))
      const active = this.tasks.filter((t) => t.status === 'downloading').length
      const slots = max - active
      if (slots <= 0) return
      const queued = this.tasks.filter((t) => t.status === 'queued').sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      for (const task of queued.slice(0, slots)) {
        void this.startTask(task.id)
      }
    },
    async startTask(taskId: string): Promise<void> {
      const task = this.tasks.find((t) => t.id === taskId)
      if (!task || task.status === 'downloading') return
      try {
        const payload = await this.buildPayload(task)
        task.status = 'downloading'
        task.updatedAt = new Date().toISOString()
        task.errorCode = undefined
        task.errorMessage = undefined
        await this.persist(task)
        const bridge = desktopBridge()
        const handlers = bridge ? {} : this.webHandlers()
        await startDownload(payload, handlers)
      } catch (error) {
        const apiError = toGiteeApiError(error)
        await this.applyEvent({ id: task.id, downloadedBytes: task.downloadedBytes, status: 'failed', errorCode: apiError.code, errorMessage: apiError.message })
      }
    },
    async resumeTask(taskId: string, silent = false): Promise<void> {
      const task = this.tasks.find((t) => t.id === taskId)
      if (!task) return
      if (task.status !== 'paused' && task.status !== 'failed') return
      const bridge = desktopBridge()
      try {
        const payload = await this.buildPayload(task)
        task.status = 'downloading'
        task.errorCode = undefined
        task.errorMessage = undefined
        task.updatedAt = new Date().toISOString()
        await this.persist(task)
        if (bridge) {
          await resumeDownload(task, payload, {})
        } else {
          await resumeDownload(task, payload, this.webHandlers())
        }
      } catch (error) {
        const apiError = toGiteeApiError(error)
        await this.applyEvent({ id: task.id, downloadedBytes: task.downloadedBytes, status: 'failed', errorCode: apiError.code, errorMessage: apiError.message })
        if (!silent) useUiStore().error(apiError.message)
      }
    },
    async retryTask(taskId: string): Promise<void> {
      await this.resumeTask(taskId)
    },
    async pauseTask(taskId: string): Promise<void> {
      const task = this.tasks.find((t) => t.id === taskId)
      if (!task || task.status !== 'downloading') return
      const bridge = desktopBridge()
      try {
        if (bridge) {
          await pauseDownload(task)
        } else {
          webPausedIds.add(task.id)
          await pauseDownload(task)
        }
      } catch (error) {
        useUiStore().warn(error instanceof Error ? error.message : String(error))
      }
    },
    async cancelTask(taskId: string): Promise<void> {
      const task = this.tasks.find((t) => t.id === taskId)
      if (!task) return
      if (!['downloading', 'queued', 'paused'].includes(task.status)) return
      try {
        await ElMessageBox.confirm(t('download.cancelConfirm'), t('common.confirmTitle'), {
          type: 'warning',
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
        })
      } catch {
        return
      }
      try {
        if (task.status !== 'queued') await cancelDownload(task.id)
        task.status = 'canceled'
        task.speed = 0
        task.errorCode = 'CANCELLED'
        task.errorMessage = '已取消'
        task.updatedAt = new Date().toISOString()
        await this.persist(task)
        await this.log('download.cancel', 'canceled', `取消下载：${task.fileName}`, task)
        useUiStore().info(t('download.cancelSuccess'))
        this.pump()
      } catch (error) {
        useUiStore().error(error instanceof Error ? error.message : String(error))
      }
    },
    async removeTask(taskId: string): Promise<void> {
      const task = this.tasks.find((t) => t.id === taskId)
      if (!task) return
      if (['downloading', 'queued', 'paused'].includes(task.status)) {
        try {
          await cancelDownload(task.id)
        } catch {
          // ignore
        }
      }
      try {
        await db.downloads.delete(taskId)
      } catch {
        // ignore
      }
      this.tasks = this.tasks.filter((t) => t.id !== taskId)
      useUiStore().info(t('download.removed'))
    },
    async clearCompleted(): Promise<void> {
      const removable = this.tasks.filter((t) => ['success', 'failed', 'canceled'].includes(t.status))
      if (!removable.length) return
      try {
        await ElMessageBox.confirm(t('download.clearCompletedConfirm'), t('common.confirmTitle'), {
          type: 'info',
          confirmButtonText: t('common.confirm'),
          cancelButtonText: t('common.cancel'),
        })
      } catch {
        return
      }
      const ids = removable.map((t) => t.id)
      try {
        await db.downloads.bulkDelete(ids)
      } catch {
        // ignore
      }
      this.tasks = this.tasks.filter((t) => !ids.includes(t.id))
      useUiStore().success(t('download.clearSuccess'))
    },
    async applyEvent(event: DownloadProgressEvent): Promise<void> {
      const task = this.tasks.find((t) => t.id === event.id)
      if (!task) return
      if (event.downloadedBytes !== undefined) task.downloadedBytes = event.downloadedBytes
      if (event.totalBytes !== undefined) task.totalBytes = event.totalBytes
      if (event.speed !== undefined) task.speed = event.speed
      if (event.etaSeconds !== undefined) task.etaSeconds = event.etaSeconds
      if (event.supportsRange !== undefined) task.supportsRange = event.supportsRange
      if (event.contentType) task.contentType = event.contentType
      if (event.checksum) task.checksum = event.checksum
      if (event.path && event.status === 'success') {
        task.targetPath = event.path
        task.fileName = basename(event.path)
      }
      if (!event.status || event.status === 'downloading') {
        task.updatedAt = new Date().toISOString()
        await this.persist(task)
        return
      }
      const previous = task.status
      task.status = event.status
      task.updatedAt = new Date().toISOString()
      if (event.status === 'success') {
        task.completedAt = new Date().toISOString()
        task.speed = 0
        task.etaSeconds = 0
        task.errorCode = undefined
        task.errorMessage = undefined
        if (!task.totalBytes) task.totalBytes = task.downloadedBytes
        await this.persist(task)
        if (previous !== 'success') {
          const ui = useUiStore()
          ui.success(t('download.downloadSuccess', { name: task.fileName }))
          await this.log('download.success', 'success', `下载完成：${task.fileName}（${formatBytes(task.totalBytes)}）`, task)
        }
      } else if (event.status === 'failed') {
        task.errorCode = event.errorCode
        task.errorMessage = event.errorMessage
        task.speed = 0
        await this.persist(task)
        if (previous !== 'failed') {
          const ui = useUiStore()
          const reason = event.errorMessage || event.errorCode || ''
          ui.error(t('download.downloadFailed', { reason }))
          await this.log('download.failed', 'failed', `下载失败：${task.fileName}：${reason}`, task, { errorCode: event.errorCode })
        }
      } else if (event.status === 'paused') {
        task.speed = 0
        task.errorMessage = event.errorMessage || '已暂停'
        await this.persist(task)
        await this.log('download.pause', 'canceled', `暂停下载：${task.fileName}`, task)
      } else if (event.status === 'canceled') {
        task.speed = 0
        task.errorCode = 'CANCELLED'
        task.errorMessage = event.errorMessage || '已取消'
        await this.persist(task)
        await this.log('download.cancel', 'canceled', `取消下载：${task.fileName}`, task)
      } else if (event.status === 'queued') {
        await this.persist(task)
      }
      this.pump()
    },
    async openDownloadDir(): Promise<void> {
      const ui = useUiStore()
      const bridge = desktopBridge()
      if (bridge) {
        try {
          const settings = useSettingsStore()
          const dir = (settings.settings.downloadDir || (await getDefaultDownloadDir())).replace(/[\\/]+$/, '')
          if (!dir) {
            ui.info(t('download.openDirFailed'))
            return
          }
          const result = await bridge.openPath(dir)
          if (result) ui.error(result)
        } catch (error) {
          ui.error(error instanceof Error ? error.message : t('download.openDirFailed'))
        }
        return
      }
      const android = typeof window !== 'undefined' ? window.giteeMateAndroid : undefined
      if (android?.openDownloadDir) {
        try {
          if (android.openDownloadDir()) return
        } catch {
          // fall through
        }
        const path = android.getDownloadDir?.() || ''
        ui.info(path ? t('download.downloadDirPath', { path }) : t('download.openDirFailed'))
        return
      }
      ui.info(t('download.webOpenFolderHint'))
    },
    async openFolder(task: DownloadTask): Promise<void> {
      const bridge = desktopBridge()
      if (bridge) {
        try {
          await bridge.showItemInFolder(task.targetPath)
        } catch (error) {
          useUiStore().error(error instanceof Error ? error.message : t('download.openFileFailed'))
        }
        return
      }
      const android = typeof window !== 'undefined' ? window.giteeMateAndroid : undefined
      if (android?.openDownloadDir) {
        await this.openDownloadDir()
        return
      }
      useUiStore().info(t('download.webOpenFolderHint'))
    },
    async openFile(task: DownloadTask): Promise<void> {
      const bridge = desktopBridge()
      const android = typeof window !== 'undefined' ? window.giteeMateAndroid : undefined
      if (!bridge && !android) {
        useUiStore().info(t('download.webOpenFolderHint'))
        return
      }
      if (task.risky) {
        try {
          await ElMessageBox.confirm(t('download.riskConfirm', { name: task.fileName }), t('download.riskConfirmTitle'), {
            type: 'warning',
            confirmButtonText: t('common.confirm'),
            cancelButtonText: t('common.cancel'),
          })
        } catch {
          return
        }
      }
      if (bridge) {
        try {
          const result = await bridge.openPath(task.targetPath)
          if (result) useUiStore().error(result)
        } catch (error) {
          useUiStore().error(error instanceof Error ? error.message : t('download.openFileFailed'))
        }
        return
      }
      try {
        const opened = android!.openFile(task.targetPath)
        if (opened === false) useUiStore().error(t('download.fileMissingHint'))
      } catch (error) {
        useUiStore().error(error instanceof Error ? error.message : t('download.openFileFailed'))
      }
    },
    async shareTask(task: DownloadTask): Promise<void> {
      const bridge = desktopBridge()
      if (bridge) {
        await bridge.showItemInFolder(task.targetPath)
        return
      }
      const android = typeof window !== 'undefined' ? window.giteeMateAndroid : undefined
      if (android) {
        try {
          const shared = android.shareFile(task.targetPath, task.contentType || 'application/octet-stream')
          if (shared === false) useUiStore().error(t('download.fileMissingHint'))
        } catch (error) {
          useUiStore().error(error instanceof Error ? error.message : t('download.openFileFailed'))
        }
      } else {
        useUiStore().info(t('download.webOpenFolderHint'))
      }
    },
    async clearAllRecords(): Promise<void> {
      for (const task of [...this.tasks]) {
        if (['downloading', 'queued', 'paused'].includes(task.status)) {
          try {
            await cancelDownload(task.id)
          } catch {
            // ignore
          }
        }
      }
      await db.downloads.clear()
      this.tasks = []
    },
    async clearRecordsForAccount(accountId: string): Promise<void> {
      await db.downloads.where('accountId').equals(accountId).delete()
      this.tasks = this.tasks.filter((t) => t.accountId !== accountId || ['downloading', 'paused'].includes(t.status))
    },
    isAuthError(task: DownloadTask): boolean {
      return task.errorCode === 'AUTH_INVALID'
    },
  },
})

export { isGiteeApiError }
