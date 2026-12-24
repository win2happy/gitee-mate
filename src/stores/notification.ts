import { defineStore } from 'pinia'
import type { NotificationItem } from '@/shared/types'
import { fetchNotificationCount, fetchNotifications, markAllNotificationsRead, markNotificationRead } from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from './account'
import { useSettingsStore } from './settings'
import { useUiStore } from './ui'
import { useLogStore } from './log'
import {
  notificationPermission,
  onDesktopNotificationClick,
  requestNotificationPermission,
  showDesktopNotification,
} from '@/platform/notify'
import { i18n } from '@/i18n'
import { openExternalUrl } from '@/platform/files'

function t(key: string, params?: Record<string, unknown>): string {
  return i18n.global.t(key, params ?? {})
}

let pollTimer: ReturnType<typeof setTimeout> | null = null
let clickListenerBound = false
let pollingActive = false

export interface NotificationFilterState {
  status: 'all' | 'unread' | 'read'
  type: 'all' | NotificationItem['type']
}

export const useNotificationStore = defineStore('notification', {
  state: () => ({
    items: [] as NotificationItem[],
    unreadCount: 0,
    loading: false,
    loadedAt: 0,
    lastError: '' as string,
    pollingPausedUntil: 0,
    firstLoadDone: false,
    seenIds: new Set<string>(),
    pendingNavigation: null as NotificationItem | null,
    filter: { status: 'all', type: 'all' } as NotificationFilterState,
    initialized: false,
    notificationsPermission: 'default' as 'granted' | 'denied' | 'default' | 'unsupported',
  }),
  getters: {
    filteredItems(state): NotificationItem[] {
      return state.items.filter((item) => {
        if (state.filter.status === 'unread' && !item.unread) return false
        if (state.filter.status === 'read' && item.unread) return false
        if (state.filter.type !== 'all' && item.type !== state.filter.type) return false
        return true
      })
    },
    unreadItems(state): NotificationItem[] {
      return state.items.filter((i) => i.unread)
    },
  },
  actions: {
    async init() {
      if (this.initialized) return
      this.initialized = true
      this.notificationsPermission = notificationPermission()
      if (!clickListenerBound) {
        clickListenerBound = true
        onDesktopNotificationClick((payload) => {
          const item = this.items.find((i) => i.id === payload.id) ?? this.items.find((i) => i.unread)
          if (item) this.openNotification(item)
        })
      }
    },
    async refresh(silent = false, options: { skipNotify?: boolean } = {}): Promise<void> {
      await this.init()
      const accountStore = useAccountStore()
      const account = accountStore.currentAccount
      const ui = useUiStore()
      if (!account) {
        this.items = []
        this.unreadCount = 0
        return
      }
      if (!silent) this.loading = true
      this.lastError = ''
      try {
        const [count, result] = await Promise.all([
          fetchNotificationCount(account.id, true),
          fetchNotifications(account.id, { page: 1, perPage: 50 }),
        ])
        this.unreadCount = count
        this.items = result.items
        this.loadedAt = Date.now()
        await this.maybeNotifyNew(result.items, !!options.skipNotify)
        if (!silent) ui.toast('success', t('notify.loaded'))
      } catch (error) {
        const apiError = toGiteeApiError(error)
        this.lastError = apiError.message
        if (apiError.code === 'RATE_LIMITED') {
          this.pollingPausedUntil = Date.now() + Math.max(30_000, (apiError.retryAfterSeconds ?? 60) * 1000)
          if (!silent) ui.warn(t('notify.rateLimited'))
        } else if (apiError.code === 'AUTH_INVALID') {
          void accountStore.validateAccount(account.id)
          if (!silent) ui.error(t('error.AUTH_INVALID'))
        } else if (!silent) {
          ui.error(`${t('notify.loadFailed')}：${apiError.message}`)
        }
      } finally {
        this.loading = false
      }
    },
    async maybeNotifyNew(items: NotificationItem[], skip: boolean) {
      const first = !this.firstLoadDone
      const newUnread = items.filter((item) => item.unread && !this.seenIds.has(item.id))
      for (const item of items) this.seenIds.add(item.id)
      this.firstLoadDone = true
      if (first || skip || !newUnread.length) return
      const settingsStore = useSettingsStore()
      const prefs = settingsStore.settings.notificationPrefs
      if (!prefs.desktopEnabled || prefs.dnd) return
      const accountId = useAccountStore().currentAccountId
      if (prefs.accountOverrides[accountId] === false) return
      if (this.notificationsPermission === 'default') {
        this.notificationsPermission = (await requestNotificationPermission()) ? 'granted' : notificationPermission()
      }
      if (this.notificationsPermission !== 'granted') return
      for (const item of newUnread.slice(0, 5)) {
        if (!prefs.events[item.type]) continue
        void showDesktopNotification({
          title: `${t('common.appName')} · ${item.repoFullName ?? t('notify.title')}`,
          body: item.title,
          onClick: () => this.openNotification(item),
        })
      }
    },
    getPollSeconds(): number {
      const prefs = useSettingsStore().settings.notificationPrefs
      const value = Number(prefs.pollSeconds)
      return Number.isFinite(value) ? Math.max(0, value) : 120
    },
    startPolling() {
      if (pollingActive) return
      pollingActive = true
      const loop = async () => {
        if (!pollingActive) return
        const accountStore = useAccountStore()
        const seconds = this.getPollSeconds()
        if (seconds <= 0) {
          pollTimer = setTimeout(loop, 10_000)
          return
        }
        const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
        const account = accountStore.currentAccount
        const canPoll =
          visible &&
          !!account &&
          account.status !== 'invalid' &&
          Date.now() >= this.pollingPausedUntil &&
          (!this.loadedAt || Date.now() - this.loadedAt >= seconds * 1000)
        if (canPoll) {
          await this.refresh(true, { skipNotify: false })
        }
        pollTimer = setTimeout(loop, Math.min(15_000, Math.max(5_000, seconds * 1000)))
      }
      pollTimer = setTimeout(loop, 3000)
    },
    stopPolling() {
      pollingActive = false
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
    },
    async markRead(item: NotificationItem) {
      if (!item.unread) return
      const accountStore = useAccountStore()
      const ui = useUiStore()
      const accountId = accountStore.currentAccountId
      if (!accountId) return
      try {
        await markNotificationRead(accountId, item.id)
        item.unread = false
        this.unreadCount = Math.max(0, this.unreadCount - 1)
        await useLogStore().logOperation({ module: 'notification', action: 'notification.read', result: 'success', message: `标记通知已读：${item.title}`, accountId })
      } catch (error) {
        const apiError = toGiteeApiError(error)
        ui.error(`${t('notify.markReadFailed')}：${apiError.message}`)
      }
    },
    async markAllRead(): Promise<void> {
      const accountStore = useAccountStore()
      const ui = useUiStore()
      const accountId = accountStore.currentAccountId
      if (!accountId) return
      try {
        await markAllNotificationsRead(accountId)
        for (const item of this.items) item.unread = false
        this.unreadCount = 0
        ui.success(t('notify.markAllSuccess'))
        await useLogStore().logOperation({ module: 'notification', action: 'notification.readAll', result: 'success', message: '标记全部通知已读', accountId })
      } catch (error) {
        ui.error(toGiteeApiError(error).message)
      }
    },
    async openNotification(item: NotificationItem) {
      if (!item.repoFullName) {
        if (item.htmlUrl) await openExternalUrl(item.htmlUrl)
        else useUiStore().info(t('notify.targetUnavailable'))
        await this.markRead(item)
        return
      }
      this.pendingNavigation = item
      await this.markRead(item)
    },
    consumePendingNavigation(): NotificationItem | null {
      const item = this.pendingNavigation
      this.pendingNavigation = null
      return item
    },
    buildTargetRoute(item: NotificationItem): string {
      const repo = item.repoFullName
      if (!repo) return ''
      const base = `/repos/${repo}`
      const url = item.htmlUrl ?? ''
      if (item.type === 'pull_request' || /\/pulls?\//.test(url)) {
        return item.number ? `${base}?tab=pulls&number=${item.number}` : `${base}?tab=pulls`
      }
      if (item.type === 'issue' || /\/issues?\//.test(url)) {
        return item.issueIdent ? `${base}?tab=issues&number=${encodeURIComponent(item.issueIdent)}` : `${base}?tab=issues`
      }
      if (item.type === 'release' || /\/releases?\//.test(url)) {
        return `${base}?tab=releases`
      }
      return base
    },
    async ensurePermission(): Promise<boolean> {
      const granted = await requestNotificationPermission()
      this.notificationsPermission = granted ? 'granted' : notificationPermission()
      if (!granted) useUiStore().warn(t('notify.webNotifyDenied'))
      return granted
    },
    resetForAccount() {
      this.items = []
      this.unreadCount = 0
      this.loadedAt = 0
      this.firstLoadDone = false
      this.seenIds = new Set<string>()
      this.lastError = ''
      this.pendingNavigation = null
    },
  },
})
