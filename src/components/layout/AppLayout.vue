<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  Bell,
  Box,
  Clock,
  Connection,
  Document,
  Download,
  Expand,
  Fold,
  FolderOpened,
  Guide,
  Lock,
  Menu,
  Moon,
  Odometer,
  QuestionFilled,
  Search,
  Setting,
  Share,
  Star,
  Sunny,
  Tickets,
  User,
} from '@element-plus/icons-vue'
import type { Component } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import brandLogo from '@/assets/logo.png'
import { useAccountStore } from '@/stores/account'
import { useUiStore } from '@/stores/ui'
import { useNotificationStore } from '@/stores/notification'
import { useDownloadStore } from '@/stores/download'
import { openExternalUrl } from '@/platform/files'
import DownloadPanel from '@/components/download/DownloadPanel.vue'
import CommandPalette from '@/components/common/CommandPalette.vue'
import PageTabs from '@/components/layout/PageTabs.vue'

interface NavItem {
  route: string
  labelKey: string
  icon: Component
  badge?: number
  match: (path: string) => boolean
}

const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const settingsStore = useSettingsStore()
const accountStore = useAccountStore()
const ui = useUiStore()
const notifications = useNotificationStore()
const downloads = useDownloadStore()
const mainContent = ref<HTMLElement | null>(null)

function skipToContent() {
  mainContent.value?.focus()
}

const desktop = typeof window !== 'undefined' && !!window.giteeMateDesktop
const sidebarCollapsed = computed(() => settingsStore.settings.sidebarCollapsed && !ui.mobileNavOpen)

const mainNav = computed<NavItem[]>(() => [
  { route: '/', labelKey: 'nav.dashboard', icon: Odometer, match: (p) => p === '/' },
  { route: '/repos', labelKey: 'nav.repos', icon: FolderOpened, match: (p) => p === '/repos' || p.startsWith('/repos/') },
  { route: '/search', labelKey: 'nav.search', icon: Search, match: (p) => p === '/search' },
  { route: '/favorites', labelKey: 'nav.favorites', icon: Star, match: (p) => p === '/favorites' },
  { route: '/issues', labelKey: 'nav.issues', icon: Tickets, match: (p) => p === '/issues' },
  { route: '/pulls', labelKey: 'nav.pulls', icon: Share, match: (p) => p === '/pulls' },
  { route: '/releases', labelKey: 'nav.releases', icon: Box, match: (p) => p === '/releases' },
  { route: '/notifications', labelKey: 'nav.notifications', icon: Bell, badge: notifications.unreadCount, match: (p) => p === '/notifications' },
  { route: '/local-repos', labelKey: 'nav.localRepos', icon: Connection, match: (p) => p === '/local-repos' },
  { route: '/accounts', labelKey: 'nav.accounts', icon: User, match: (p) => p === '/accounts' },
  { route: '/settings', labelKey: 'nav.settings', icon: Setting, match: (p) => p === '/settings' },
])

const footerNav = computed<NavItem[]>(() => [
  { route: '/logs', labelKey: 'nav.logs', icon: Document, match: (p) => p === '/logs' },
  { route: '/help', labelKey: 'nav.help', icon: QuestionFilled, match: (p) => p === '/help' },
])

const pageTitle = computed(() => {
  const key = route.meta.titleKey as string | undefined
  return key ? t(key) : 'GiteeMate'
})
const isDark = computed(() => settingsStore.effectiveTheme === 'dark')

/** 移动端底部导航：本地仓库归入“更多”菜单，通知在顶部铃铛入口，第三个位置放 Issue，第四个位置放收藏 */
const primaryMobileNav = computed<NavItem[]>(() => [
  { route: '/', labelKey: 'nav.dashboard', icon: Odometer, match: (p: string) => p === '/' },
  { route: '/repos', labelKey: 'nav.repos', icon: FolderOpened, match: (p: string) => p === '/repos' || p.startsWith('/repos/') },
  { route: '/issues', labelKey: 'nav.issues', icon: Tickets, match: (p: string) => p === '/issues' },
  { route: '/favorites', labelKey: 'nav.favorites', icon: Star, match: (p: string) => p === '/favorites' },
])

function isActive(item: NavItem): boolean {
  return item.match(route.path)
}

function go(path: string) {
  ui.closeMobileNav()
  router.push(path)
}

function handleAccountCommand(command: string) {
  if (command === '__manage__') {
    router.push('/accounts')
    return
  }
  if (command === '__add__') {
    router.push({ path: '/accounts', query: { add: '1' } })
    return
  }
  void accountStore.switchAccount(command).then(() => {
    notifications.resetForAccount()
    void notifications.refresh(true, { skipNotify: true })
    ui.info(`${t('account.current')}：${accountStore.currentAccount?.note || accountStore.currentAccount?.login || ''}`)
  })
}

function accountLabel(account: { note?: string; login: string }): string {
  return account.note ? `${account.note}（${account.login}）` : account.login
}

function toggleTheme() {
  settingsStore.setTheme(isDark.value ? 'light' : 'dark')
  ui.success(settingsStore.settings.theme === 'dark' ? t('ui.themeDark') : t('ui.themeLight'))
}

function toggleLocale() {
  settingsStore.setLocale(locale.value === 'zh-CN' ? 'en-US' : 'zh-CN')
  settingsStore.applyAppearance()
}

function lockNow() {
  settingsStore.lock()
}

function toggleSidebar() {
  if (window.innerWidth <= 860) {
    ui.closeMobileNav()
    return
  }
  settingsStore.update({ sidebarCollapsed: !settingsStore.settings.sidebarCollapsed })
}

function toggleDownloadPanel() {
  ui.toggleDownloadPanel()
}

function handleShortcut(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    ui.openCommandPalette(true)
  } else if (event.key === 'Escape') {
    ui.closeMobileNav()
  }
}

watch(
  () => notifications.pendingNavigation,
  (item) => {
    if (!item) return
    const pending = notifications.consumePendingNavigation()
    if (!pending) return
    const target = notifications.buildTargetRoute(pending)
    if (target) {
      router.push(target)
    } else if (pending.htmlUrl) {
      void openExternalUrl(pending.htmlUrl)
      ui.info(t('notify.targetUnavailable'))
    }
  },
)

watch(
  () => accountStore.currentAccountId,
  (id, old) => {
    if (id === old) return
    notifications.resetForAccount()
    if (id) void notifications.refresh(true, { skipNotify: true })
  },
)

watch(
  () => [route.meta.titleKey, locale.value] as const,
  () => {
    document.title = `${pageTitle.value} · GiteeMate`
  },
  { immediate: true },
)

watch(
  () => route.fullPath,
  () => {
    ui.closeMobileNav()
    ui.openCommandPalette(false)
  },
)

onMounted(() => {
  window.addEventListener('keydown', handleShortcut)
  notifications.startPolling()
  if (accountStore.currentAccountId) void notifications.refresh(true, { skipNotify: false })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleShortcut)
  notifications.stopPolling()
})
</script>

<template>
  <a class="gm-skip-link" href="#main-content" @click.prevent="skipToContent">{{ t('nav.skipToContent') }}</a>
  <div class="gm-layout">
    <div v-if="ui.mobileNavOpen" class="gm-sidebar-backdrop" @click="ui.closeMobileNav()" />
    <aside class="gm-sidebar" :class="{ collapsed: sidebarCollapsed, 'mobile-open': ui.mobileNavOpen }" aria-label="GiteeMate">
      <div class="gm-sidebar-brand" role="button" tabindex="0" @click="go('/')" @keydown.enter="go('/')">
        <img class="gm-brand-logo" :src="brandLogo" alt="GiteeMate" draggable="false" />
        <span v-if="!sidebarCollapsed" class="gm-brand-name">GiteeMate</span>
      </div>
      <nav class="gm-sidebar-nav" :aria-label="t('nav.mainNav')">
        <button
          v-for="item in mainNav"
          :key="item.route"
          class="gm-nav-item"
          :class="{ active: isActive(item) }"
          :title="sidebarCollapsed ? t(item.labelKey) : undefined"
          :aria-current="isActive(item) ? 'page' : undefined"
          @click="go(item.route)"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span v-if="!sidebarCollapsed">{{ t(item.labelKey) }}</span>
          <span v-if="!sidebarCollapsed && item.badge" class="gm-nav-count">{{ item.badge > 99 ? '99+' : item.badge }}</span>
        </button>
      </nav>
      <div class="gm-sidebar-footer">
        <button
          v-for="item in footerNav"
          :key="item.route"
          class="gm-nav-item"
          :class="{ active: isActive(item) }"
          :title="sidebarCollapsed ? t(item.labelKey) : undefined"
          @click="go(item.route)"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span v-if="!sidebarCollapsed">{{ t(item.labelKey) }}</span>
        </button>
        <button class="gm-nav-item gm-desktop-only" :title="sidebarCollapsed ? t('ui.sidebarCollapsed') : t('ui.sidebarCollapsed')" @click="toggleSidebar">
          <el-icon><component :is="sidebarCollapsed ? Expand : Fold" /></el-icon>
          <span v-if="!sidebarCollapsed">{{ t('ui.sidebarCollapsed') }}</span>
        </button>
        <div v-if="!sidebarCollapsed" class="gm-small gm-tertiary" style="padding: 6px 12px 2px; line-height: 1.4">
          {{ t('common.tagline') }}
        </div>
      </div>
    </aside>

    <div class="gm-main">
      <header class="gm-header">
        <button class="gm-icon-btn gm-mobile-bar" :aria-label="t('nav.openMenu')" @click="ui.openMobileNav()">
          <el-icon><Menu /></el-icon>
        </button>
        <h1 class="gm-header-title">{{ pageTitle }}</h1>
        <div class="gm-header-spacer" />

        <div class="gm-header-actions">
          <el-dropdown v-if="accountStore.accounts.length" trigger="click" @command="handleAccountCommand">
            <button class="gm-account-switch" :title="t('dashboard.currentAccount')">
              <img v-if="accountStore.currentAccount?.avatarUrl" :src="accountStore.currentAccount.avatarUrl" class="gm-avatar" :alt="accountStore.currentAccount.login" referrerpolicy="no-referrer" />
              <span v-else class="gm-avatar" style="display: inline-flex; align-items: center; justify-content: center">
                <el-icon><User /></el-icon>
              </span>
              <span class="gm-account-name gm-desktop-only">{{ accountStore.currentAccount ? accountLabel(accountStore.currentAccount) : t('account.noAccounts') }}</span>
              <el-icon class="gm-desktop-only"><ArrowDown /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="acc in accountStore.accounts" :key="acc.id" :command="acc.id" :disabled="acc.id === accountStore.currentAccountId">
                  <div class="gm-flex" style="min-width: 190px; justify-content: space-between">
                    <span>{{ accountLabel(acc) }}</span>
                    <span v-if="acc.id === accountStore.currentAccountId" class="gm-chip success">{{ t('account.current') }}</span>
                    <span v-else-if="acc.status !== 'active'" class="gm-chip warning">{{ t(`account.statusLabel.${acc.status}`) }}</span>
                  </div>
                </el-dropdown-item>
                <el-dropdown-item divided command="__add__">
                  <el-icon><Plus /></el-icon> {{ t('account.addAccount') }}
                </el-dropdown-item>
                <el-dropdown-item command="__manage__">
                  <el-icon><Setting /></el-icon> {{ t('account.title') }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-button v-else size="small" type="primary" @click="router.push({ path: '/accounts', query: { add: '1' } })">{{ t('account.addAccount') }}</el-button>

          <el-tooltip :content="t('common.commandPalette')" placement="bottom">
            <button class="gm-icon-btn" :aria-label="t('common.commandPalette')" :title="t('common.commandPalette')" @click="ui.openCommandPalette(true)">
              <el-icon><Search /></el-icon>
            </button>
          </el-tooltip>
          <el-tooltip :content="t('download.title')" placement="bottom">
            <button class="gm-icon-btn" :aria-label="t('download.title')" @click="toggleDownloadPanel">
              <el-icon><Download /></el-icon>
              <span v-if="downloads.activeCount" class="gm-dot-badge">{{ downloads.activeCount }}</span>
            </button>
          </el-tooltip>
          <el-tooltip :content="t('nav.notifications')" placement="bottom">
            <button class="gm-icon-btn" :aria-label="t('nav.notifications')" @click="router.push('/notifications')">
              <el-icon><Bell /></el-icon>
              <span v-if="notifications.unreadCount" class="gm-dot-badge">{{ notifications.unreadCount > 99 ? '99+' : notifications.unreadCount }}</span>
            </button>
          </el-tooltip>
          <el-tooltip :content="t('nav.theme')" placement="bottom">
            <button class="gm-icon-btn gm-mobile-theme-btn" :aria-label="t('nav.theme')" :title="t('nav.theme')" @click="toggleTheme">
              <el-icon><component :is="isDark ? Sunny : Moon" /></el-icon>
            </button>
          </el-tooltip>
          <el-tooltip :content="t('nav.language')" placement="bottom">
            <button class="gm-icon-btn gm-desktop-only" :aria-label="t('nav.language')" style="width: auto; padding: 0 8px; font-size: 12px; font-weight: 600" @click="toggleLocale">
              {{ locale === 'zh-CN' ? 'EN' : '中' }}
            </button>
          </el-tooltip>
          <el-tooltip v-if="settingsStore.lockEnabled" :content="t('nav.lock')" placement="bottom">
            <button class="gm-icon-btn gm-desktop-only" :aria-label="t('nav.lock')" @click="lockNow">
              <el-icon><Lock /></el-icon>
            </button>
          </el-tooltip>
        </div>
      </header>

      <div v-if="!ui.online" class="gm-alert-banner" style="border-radius: 0; border-bottom: 1px solid var(--gm-border)" role="status">
        <el-icon><Warning /></el-icon>
        {{ t('dashboard.offlineDesc') }}
      </div>

      <PageTabs />

      <main id="main-content" ref="mainContent" class="gm-content" tabindex="-1">
        <div class="gm-content-inner">
          <router-view v-slot="{ Component }">
            <component :is="Component" />
          </router-view>
        </div>
      </main>

      <nav class="gm-mobile-nav" :aria-label="t('nav.mainNav')">
        <button v-for="item in primaryMobileNav" :key="item.route" :class="{ active: item.match(route.path) }" @click="go(item.route)">
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ t(item.labelKey) }}</span>
          <span v-if="item.badge" class="gm-dot-badge" style="position: absolute; top: 4px; left: 50%; margin-left: 6px">{{ item.badge > 99 ? '99+' : item.badge }}</span>
        </button>
        <button :class="{ active: ui.mobileNavOpen }" @click="ui.openMobileNav()">
          <el-icon><Menu /></el-icon>
          <span>{{ t('nav.more') }}</span>
        </button>
      </nav>
    </div>
  </div>

  <el-drawer v-model="ui.downloadPanelOpen" direction="rtl" size="min(480px, 100vw)" class="gm-drawer" :with-header="false">
    <DownloadPanel @close="ui.toggleDownloadPanel(false)" />
  </el-drawer>
  <CommandPalette v-model="ui.commandPaletteOpen" />
</template>

<style scoped>
.gm-account-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--gm-border);
  background: var(--gm-surface);
  border-radius: 18px;
  padding: 3px 10px 3px 4px;
  cursor: pointer;
  color: var(--gm-text);
  max-width: 240px;
  height: 34px;
}
.gm-account-switch:hover {
  border-color: var(--gm-primary);
}
@media (max-width: 860px) {
  .gm-account-switch {
    width: 34px;
    height: 34px;
    padding: 2px;
    gap: 0;
    justify-content: center;
    border-radius: 50%;
    flex: none;
  }
  .gm-account-switch .gm-avatar {
    width: 28px;
    height: 28px;
    border-radius: 50%;
  }
}
.gm-account-name {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 150px;
}
.gm-skip-link {
  position: absolute;
  left: -9999px;
  top: 4px;
  z-index: 1000;
  background: var(--gm-primary);
  color: #fff;
  padding: 6px 12px;
  border-radius: 6px;
}
.gm-skip-link:focus {
  left: 8px;
}
</style>
