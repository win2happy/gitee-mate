import { createApp, type Component } from 'vue'

Error.stackTraceLimit = 40
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import App from './App.vue'
import router from './router'
import { i18n } from './i18n'
import './styles/main.css'
import { useSettingsStore } from './stores/settings'
import { useAccountStore } from './stores/account'
import { useLogStore } from './stores/log'
import { useDownloadStore } from './stores/download'
import { useLocalGitStore } from './stores/localGit'
import { useNotificationStore } from './stores/notification'
import { useUiStore } from './stores/ui'

// OAuth 回调：Gitee 会重定向到 redirect_uri?code=...，Hash 路由需要把它转换到 /#/oauth/callback
function normalizeOAuthCallback() {
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.has('code') && !window.location.hash) {
      const code = params.get('code') || ''
      const state = params.get('state') || ''
      const hash = `#/oauth/callback?code=${encodeURIComponent(code)}${state ? `&state=${encodeURIComponent(state)}` : ''}`
      window.history.replaceState(null, '', `${window.location.pathname}${hash}`)
    }
  } catch {
    // ignore
  }
}
normalizeOAuthCallback()

/**
 * 横向滚动容器（标签栏、快捷访问条、面包屑）在窄屏下支持直接滚动鼠标滚轮横向滚动，
 * 解决桌面端预览面板没有触控、隐藏滚动条后无法滚动的问题。
 */
function installHorizontalWheel() {
  document.addEventListener(
    'wheel',
    (event) => {
      if (event.defaultPrevented || event.ctrlKey) return
      const target = event.target as HTMLElement | null
      const scroller = target?.closest?.('.gm-tabs, .gm-page-tabs, .gm-fav-bar, .gm-code-crumbs') as HTMLElement | null
      if (!scroller) return
      if (scroller.scrollWidth <= scroller.clientWidth + 1) return
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      event.preventDefault()
      scroller.scrollLeft += event.deltaY
    },
    { passive: false },
  )
}
installHorizontalWheel()

const app = createApp(App)
const pinia = createPinia()
app.use(pinia)
app.use(i18n)
app.use(ElementPlus)

for (const [name, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(name, component as Component)
}

app.config.errorHandler = (error, _instance, info) => {
  const message = error instanceof Error ? error.message : String(error)
  const logStore = useLogStore(pinia)
  void logStore
    .logOperation({ module: 'vue', action: 'error', result: 'failed', message: `渲染错误：${message}`, context: { info, stack: error instanceof Error ? error.stack : undefined } })
    .catch(() => undefined)
  console.error(`[GiteeMate] ${info} :: ${message}${error instanceof Error && error.stack ? '\n' + error.stack : ''}`)
}

async function bootstrap() {
  const settingsStore = useSettingsStore(pinia)
  settingsStore.init()

  const logStore = useLogStore(pinia)
  try {
    await logStore.init()
    logStore.setRetention(settingsStore.settings.logRetentionMax)
  } catch {
    // 日志初始化失败不阻塞应用
  }

  const accountStore = useAccountStore(pinia)
  try {
    await accountStore.init()
  } catch (error) {
    console.error('[GiteeMate] account init failed', error)
  }

  const downloadStore = useDownloadStore(pinia)
  try {
    await downloadStore.init()
  } catch {
    // ignore
  }

  const localGitStore = useLocalGitStore(pinia)
  try {
    await localGitStore.init()
  } catch {
    // ignore
  }

  const notificationStore = useNotificationStore(pinia)
  try {
    await notificationStore.init()
  } catch {
    // ignore
  }

  useUiStore(pinia).init()

  app.use(router)
  await router.isReady()
  app.mount('#app')
}

void bootstrap()
