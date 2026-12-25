import { defineStore } from 'pinia'
import { ElMessage } from 'element-plus'

export type ToastType = 'success' | 'info' | 'warning' | 'error'

export const useUiStore = defineStore('ui', {
  state: () => ({
    online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
    mobileNavOpen: false,
    downloadPanelOpen: false,
    commandPaletteOpen: false,
    listenersBound: false,
    globalError: '' as string,
    lastOnlineChangeAt: 0,
  }),
  actions: {
    init() {
      if (this.listenersBound || typeof window === 'undefined') return
      this.listenersBound = true
      window.addEventListener('online', () => {
        this.online = true
        this.lastOnlineChangeAt = Date.now()
      })
      window.addEventListener('offline', () => {
        this.online = false
        this.lastOnlineChangeAt = Date.now()
      })
    },
    toast(type: ToastType, message: string, duration = 3000) {
      try {
        ElMessage({ type, message, duration, showClose: true, grouping: true })
      } catch {
        // 非组件环境忽略
      }
    },
    success(message: string) {
      this.toast('success', message)
    },
    info(message: string) {
      this.toast('info', message)
    },
    warn(message: string) {
      this.toast('warning', message)
    },
    error(message: string) {
      this.toast('error', message, 4500)
    },
    openMobileNav() {
      this.mobileNavOpen = true
    },
    closeMobileNav() {
      this.mobileNavOpen = false
    },
    toggleDownloadPanel(force?: boolean) {
      this.downloadPanelOpen = force === undefined ? !this.downloadPanelOpen : force
    },
    openCommandPalette(force = true) {
      this.commandPaletteOpen = force
    },
  },
})
