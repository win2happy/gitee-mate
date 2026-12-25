import { defineStore } from 'pinia'
import type { LockSettings, NotificationPrefs, Settings, ThemeMode, LocaleCode } from '@/shared/types'
import { hashSecret, verifySecret } from '@/storage/crypto'
import { db } from '@/storage/db'
import { getSecureStore } from '@/storage/secureStore'
import { i18n } from '@/i18n'

const SETTINGS_KEY = 'gitee-mate:settings:v1'

export function defaultLockSettings(): LockSettings {
  return {
    enabled: false,
    mode: 'pin',
    salt: '',
    hash: '',
    autoLock: 'background',
    timeoutMinutes: 5,
  }
}

export function defaultNotificationPrefs(): NotificationPrefs {
  return {
    desktopEnabled: true,
    dnd: false,
    pollSeconds: 120,
    events: {
      issue: true,
      pull_request: true,
      comment: true,
      mention: true,
      release: true,
      other: true,
    },
    accountOverrides: {},
  }
}

export function defaultSettings(): Settings {
  return {
    theme: 'system',
    locale: 'zh-CN',
    pageSize: 20,
    density: 'comfortable',
    fontSize: 'medium',
    sidebarCollapsed: false,
    multiTab: false,
    cacheTtlMinutes: 5,
    notificationPrefs: defaultNotificationPrefs(),
    downloadDir: '',
    askDownloadPath: true,
    concurrentDownloads: 2,
    autoResumeDownloads: false,
    defaultDedupeDownloads: true,
    gitPath: 'git',
    sshKeyPath: '',
    sshPassphraseSaved: false,
    gitProxy: '',
    sshKnownHosts: {},
    lock: defaultLockSettings(),
    privacyMode: false,
    secureScreen: false,
    keepLocalRepoOnDelete: false,
    includeRepoNamesInDiagnostics: false,
    logRetentionMax: 3000,
    defaultSearchScope: 'public',
  }
}

export function mergeSettings(raw: Partial<Settings> | null | undefined): Settings {
  const base = defaultSettings()
  if (!raw) return base
  return {
    ...base,
    ...raw,
    notificationPrefs: {
      ...base.notificationPrefs,
      ...(raw.notificationPrefs ?? {}),
      events: { ...base.notificationPrefs.events, ...(raw.notificationPrefs?.events ?? {}) },
      accountOverrides: { ...base.notificationPrefs.accountOverrides, ...(raw.notificationPrefs?.accountOverrides ?? {}) },
    },
    lock: { ...base.lock, ...(raw.lock ?? {}) },
    sshKnownHosts: { ...(raw.sshKnownHosts ?? {}) },
  }
}

function readStoredSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return defaultSettings()
    return mergeSettings(JSON.parse(raw) as Partial<Settings>)
  } catch {
    return defaultSettings()
  }
}

let themeMedia: MediaQueryList | null = null
let themeListenerBound = false
let visibilityListenerBound = false
let idleTimer: ReturnType<typeof setInterval> | null = null
let lastActivityAt = Date.now()
let activityThrottle = 0

export const useSettingsStore = defineStore('settings', {
  state: () => ({
    settings: defaultSettings(),
    initialized: false,
    locked: false,
    idleWarning: false,
    effectiveTheme: 'light' as 'light' | 'dark',
  }),
  getters: {
    isDark(state): boolean {
      return state.effectiveTheme === 'dark'
    },
    lockEnabled(state): boolean {
      return state.settings.lock.enabled
    },
    pageSize(state): number {
      return state.settings.pageSize
    },
    locale(state): LocaleCode {
      return state.settings.locale
    },
  },
  actions: {
    init() {
      if (this.initialized) return
      this.settings = readStoredSettings()
      this.initialized = true
      if (this.settings.lock.enabled && this.settings.lock.hash) {
        this.locked = true
      }
      this.applyAppearance()
      this.applyLocale()
      this.bindThemeListener()
      this.bindLockListeners()
      this.updateIdleTimer()
    },
    persist() {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings))
      } catch {
        // 本地存储不可用（如隐私模式）时忽略持久化失败，内存配置仍生效
      }
    },
    update(patch: Partial<Settings>) {
      this.settings = mergeSettings({ ...this.settings, ...patch })
      this.persist()
      this.applyAppearance()
      if (patch.locale) this.applyLocale()
      this.updateIdleTimer()
    },
    setTheme(theme: ThemeMode) {
      this.update({ theme })
    },
    setLocale(locale: LocaleCode) {
      this.update({ locale })
    },
    applyAppearance() {
      const root = document.documentElement
      const preferDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
      const theme = this.settings.theme === 'system' ? (preferDark ? 'dark' : 'light') : this.settings.theme
      this.effectiveTheme = theme
      root.classList.toggle('dark', theme === 'dark')
      root.dataset.theme = theme
      root.dataset.density = this.settings.density
      root.dataset.fontSize = this.settings.fontSize
      root.classList.toggle('privacy-mode', this.settings.privacyMode)
      root.style.colorScheme = theme
      try {
        window.giteeMateAndroid?.setSystemBars?.(theme === 'dark')
      } catch {
        // 非 Android 环境或旧版本壳忽略
      }
      try {
        // 桌面端同步系统标题栏、窗口边框与背景色（'system' 时由 Electron 跟随系统变化）
        window.giteeMateDesktop?.setTheme?.(this.settings.theme)
      } catch {
        // 非桌面端或旧版本壳忽略
      }
    },
    applyLocale() {
      ;(i18n.global.locale as unknown as { value: string }).value = this.settings.locale
      if (typeof document !== 'undefined') document.documentElement.lang = this.settings.locale
      try {
        // 桌面端原生菜单语言跟随软件语言
        window.giteeMateDesktop?.setLocale?.(this.settings.locale)
      } catch {
        // 非桌面端或旧版本壳忽略
      }
    },
    bindThemeListener() {
      if (themeListenerBound || typeof window === 'undefined' || !window.matchMedia) return
      themeListenerBound = true
      themeMedia = window.matchMedia('(prefers-color-scheme: dark)')
      themeMedia.addEventListener('change', () => {
        if (this.settings.theme === 'system') this.applyAppearance()
      })
    },
    bindLockListeners() {
      if (visibilityListenerBound || typeof window === 'undefined') return
      visibilityListenerBound = true
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (this.settings.lock.enabled && this.settings.lock.autoLock === 'background') {
            this.lock()
          }
        } else {
          lastActivityAt = Date.now()
        }
      })
      const touch = () => {
        lastActivityAt = Date.now()
        this.idleWarning = false
      }
      window.addEventListener('pointerdown', touch, { passive: true })
      window.addEventListener('keydown', touch, { passive: true })
      window.addEventListener('mousemove', () => {
        const now = Date.now()
        if (now - activityThrottle > 1000) {
          activityThrottle = now
          lastActivityAt = now
        }
      }, { passive: true })
    },
    updateIdleTimer() {
      const enabled = this.settings.lock.enabled && this.settings.lock.autoLock === 'minutes'
      if (enabled && !idleTimer) {
        idleTimer = setInterval(() => {
          if (!this.settings.lock.enabled || this.settings.lock.autoLock !== 'minutes' || this.locked) return
          const idleMs = Date.now() - lastActivityAt
          const limit = Math.max(1, this.settings.lock.timeoutMinutes) * 60 * 1000
          if (idleMs >= limit) {
            this.lock()
          } else if (idleMs >= limit - 30_000) {
            this.idleWarning = true
          }
        }, 15_000)
      } else if (!enabled && idleTimer) {
        clearInterval(idleTimer)
        idleTimer = null
      }
    },
    async enableLock(params: { mode: 'pin' | 'password'; secret: string; autoLock?: LockSettings['autoLock']; timeoutMinutes?: number }) {
      const secret = params.secret.trim()
      if (params.mode === 'pin' && !/^\d{4,12}$/.test(secret)) {
        throw new Error('PIN_INVALID')
      }
      if (params.mode === 'password' && secret.length < 6) {
        throw new Error('PASSWORD_TOO_SHORT')
      }
      const hashed = await hashSecret(secret)
      this.settings.lock = {
        enabled: true,
        mode: params.mode,
        salt: hashed.salt,
        hash: hashed.hash,
        autoLock: params.autoLock ?? this.settings.lock.autoLock ?? 'background',
        timeoutMinutes: params.timeoutMinutes ?? this.settings.lock.timeoutMinutes ?? 5,
      }
      this.persist()
      this.locked = false
      this.updateIdleTimer()
    },
    async changeLockSecret(currentSecret: string, newSecret: string) {
      if (!(await this.verifyLockSecret(currentSecret))) throw new Error('LOCK_SECRET_WRONG')
      const secret = newSecret.trim()
      const mode = this.settings.lock.mode
      if (mode === 'pin' && !/^\d{4,12}$/.test(secret)) throw new Error('PIN_INVALID')
      if (mode === 'password' && secret.length < 6) throw new Error('PASSWORD_TOO_SHORT')
      const hashed = await hashSecret(secret)
      this.settings.lock.salt = hashed.salt
      this.settings.lock.hash = hashed.hash
      this.persist()
    },
    async updateLockOptions(patch: Partial<Pick<LockSettings, 'autoLock' | 'timeoutMinutes'>>) {
      this.settings.lock = { ...this.settings.lock, ...patch }
      this.persist()
      this.updateIdleTimer()
    },
    async verifyLockSecret(secret: string): Promise<boolean> {
      const lock = this.settings.lock
      if (!lock.hash || !lock.salt) return false
      return verifySecret(secret, lock.salt, lock.hash)
    },
    async disableLock(secret: string): Promise<boolean> {
      if (!(await this.verifyLockSecret(secret))) return false
      this.settings.lock = { ...defaultLockSettings(), autoLock: this.settings.lock.autoLock, timeoutMinutes: this.settings.lock.timeoutMinutes }
      this.persist()
      this.locked = false
      this.updateIdleTimer()
      return true
    },
    lock() {
      if (!this.settings.lock.enabled) return
      this.locked = true
    },
    async unlock(secret: string): Promise<boolean> {
      const ok = await this.verifyLockSecret(secret)
      if (ok) {
        this.locked = false
        this.idleWarning = false
        lastActivityAt = Date.now()
      }
      return ok
    },
    /** 忘记密码：清空本地数据并重新加载（会删除令牌、缓存、账号、日志和设置） */
    async resetAllLocalData() {
      try {
        localStorage.clear()
        sessionStorage.clear()
      } catch {
        // ignore
      }
      try {
        await db.delete()
      } catch {
        // ignore
      }
      try {
        await getSecureStore().clear()
      } catch {
        // ignore
      }
      location.reload()
    },
  },
})
