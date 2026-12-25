<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Bell, Box, FolderOpened, Folder, Search, Setting, Document, Star, Plus, Warning, CircleCheck, Close } from '@element-plus/icons-vue'
import type { FileFavoriteEntry, Issue, NotificationItem } from '@/shared/types'
import { formatDateTime, formatRelative, formatBytes } from '@/shared/format'
import { fetchRepoTotal, fetchUserIssues } from '@/api/gitee'
import { cachedFetch } from '@/storage/cache'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { useLibraryStore } from '@/stores/library'
import { useFileFavoritesStore } from '@/stores/fileFavorites'
import { useDownloadStore } from '@/stores/download'
import { useLocalGitStore } from '@/stores/localGit'
import { useNotificationStore } from '@/stores/notification'
import { useLogStore } from '@/stores/log'
import RepoCard from '@/components/repo/RepoCard.vue'
import brandLogo from '@/assets/logo.png'

const { t } = useI18n()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()
const library = useLibraryStore()
const fileFavorites = useFileFavoritesStore()
const downloads = useDownloadStore()
const localGit = useLocalGitStore()
const notifications = useNotificationStore()
const logStore = useLogStore()

const todoLoading = ref(false)
const todoError = ref('')
const todoIssues = ref<Issue[]>([])
const repoTotal = ref<number | null>(null)
const repoTotalLoading = ref(false)
const lastSync = ref(0)

const accountId = computed(() => accountStore.currentAccountId)
const account = computed(() => accountStore.currentAccount)

const unreadCount = computed(() => notifications.unreadCount)
const todoPrs = computed<NotificationItem[]>(() => notifications.unreadItems.filter((n) => n.type === 'pull_request').slice(0, 6))
const todoComments = computed<NotificationItem[]>(() => notifications.unreadItems.filter((n) => n.type === 'comment').slice(0, 6))
const todoMentions = computed<NotificationItem[]>(() => notifications.unreadItems.filter((n) => n.type === 'mention').slice(0, 6))
const todoFailedChecks = computed<NotificationItem[]>(() =>
  notifications.unreadItems.filter((n) => /fail|失败|error/i.test(`${n.title} ${n.content ?? ''}`)).slice(0, 5),
)
const todoCount = computed(
  () => todoIssues.value.length + todoPrs.value.length + todoComments.value.length + todoMentions.value.length + todoFailedChecks.value.length,
)

const recentRepos = computed(() => library.recentFor(accountId.value).slice(0, 6))
const favoriteEntries = computed(() => library.favoritesFor(accountId.value).slice(0, 6))
const fileFavoriteEntries = computed(() => fileFavorites.listForAccount(accountId.value))
const recentDownloads = computed(() => downloads.sortedTasks.slice(0, 5))
const recentLocalRepos = computed(() => localGit.localRepos.slice(0, 5))
const recentOps = computed(() => logStore.entries.filter((e) => e.type === 'operation').slice(0, 7))

const hasAlerts = computed(() => {
  if (!ui.online) return true
  if (account.value && account.value.status !== 'active') return true
  if (notifications.pollingPausedUntil > Date.now()) return true
  if (todoError.value) return true
  if (settingsStore.settings.privacyMode) return true
  return false
})

const homeStats = computed(() => [
  {
    key: 'repos',
    value: repoTotalLoading.value ? '…' : repoTotal.value ?? '—',
    label: t('dashboard.statsRepos'),
    icon: FolderOpened,
    action: () => router.push('/repos'),
  },
  { key: 'unread', value: unreadCount.value, label: t('dashboard.statsUnread'), icon: Bell, action: () => router.push('/notifications') },
  { key: 'todo', value: todoCount.value, label: t('dashboard.statsTodo'), icon: CircleCheck, action: () => scrollToTodo() },
  { key: 'favorites', value: library.favoritesFor(accountId.value).length, label: t('dashboard.statsFavorites'), icon: Star, action: () => router.push('/repos') },
])

function scrollToTodo() {
  document.getElementById('dashboard-todo')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function loadTodo() {
  const acc = accountStore.currentAccount
  if (!acc) {
    todoIssues.value = []
    return
  }
  todoLoading.value = true
  todoError.value = ''
  try {
    try {
      const result = await fetchUserIssues(acc.id, { filter: 'assigned', state: 'open', page: 1, perPage: 8 })
      todoIssues.value = result.items
    } catch (error) {
      todoIssues.value = []
      throw error
    }
    lastSync.value = Date.now()
  } catch (error) {
    todoError.value = error instanceof Error ? error.message : String(error)
  } finally {
    todoLoading.value = false
  }
}

async function loadRepoTotal(force = false) {
  const id = accountId.value
  if (!id) {
    repoTotal.value = null
    return
  }
  repoTotalLoading.value = true
  try {
    const minutes = accountStore.currentAccount?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
    const result = await cachedFetch<number>({
      accountId: id,
      resource: 'repo-count',
      query: {},
      ttlMs: Math.max(60_000, (Number(minutes) || 0) * 60 * 1000),
      force,
      allowStale: true,
      fetcher: () => fetchRepoTotal(id),
    })
    if (accountId.value === id) repoTotal.value = result.data
  } catch {
    if (accountId.value === id && repoTotal.value === null) repoTotal.value = null
  } finally {
    if (accountId.value === id) repoTotalLoading.value = false
  }
}

async function loadAll(force = false) {
  if (!accountId.value) return
  await Promise.all([library.init(), fileFavorites.init()])
  const tasks: Promise<unknown>[] = [loadTodo(), loadRepoTotal(force)]
  if (!notifications.loadedAt || force) {
    tasks.push(notifications.refresh(true, { skipNotify: true }))
  }
  if (!logStore.initialized) tasks.push(logStore.init())
  else if (force) tasks.push(logStore.loadLogs('operation'))
  await Promise.allSettled(tasks)
}

function openRepoByFullName(fullName: string) {
  const [owner, name] = fullName.split('/')
  if (!owner || !name) return
  void router.push(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`)
}

function openRepo(repo: { owner?: string; name?: string; fullName: string }) {
  // 优先使用 fullName（空间 path/仓库 path），企业仓库的 owner/name 可能不是真实路径
  if (repo.fullName && repo.fullName.includes('/')) {
    openRepoByFullName(repo.fullName)
    return
  }
  if (repo.owner && repo.name) void router.push(`/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`)
}

function openFileFavorite(fav: FileFavoriteEntry) {
  const query: Record<string, string> = { tab: 'code', path: fav.path }
  if (fav.ref) query.ref = fav.ref
  void router.push({ path: `/repos/${fav.repoFullName}`, query })
}

async function removeFileFavorite(fav: FileFavoriteEntry) {
  if (!accountId.value) return
  await fileFavorites.remove(accountId.value, fav.repoFullName, fav.path)
  ui.info(t('code.favoriteRemoved', { name: fav.name }))
}

function openIssue(issue: Issue) {
  void router.push(`/repos/${issue.repoFullName}?tab=issues&number=${encodeURIComponent(issue.number)}`)
}

function openNotification(item: NotificationItem) {
  void notifications.openNotification(item)
}

function openDownloadPanel() {
  ui.toggleDownloadPanel(true)
}

function downloadPercent(task: { downloadedBytes: number; totalBytes?: number; status: string }): number {
  if (task.status === 'success') return 100
  if (task.totalBytes) return Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
  return 0
}

function refreshAll() {
  void loadAll(true)
  ui.success(t('dashboard.synced'))
}

watch(accountId, () => {
  void loadAll(true)
})

onMounted(() => {
  void loadAll(false)
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ account ? t('dashboard.welcomeBack', { name: account.note || account.name || account.login }) : t('dashboard.welcome') }}</h2>
        <p class="gm-page-subtitle">{{ t('dashboard.subtitle') }}</p>
      </div>
      <div v-if="account" class="gm-page-actions">
        <span v-if="lastSync" class="gm-small gm-tertiary">{{ t('dashboard.lastSync', { time: formatDateTime(lastSync, settingsStore.locale) }) }}</span>
        <el-button :loading="todoLoading || notifications.loading || repoTotalLoading" @click="refreshAll">{{ t('dashboard.refreshAll') }}</el-button>
      </div>
    </div>

    <div v-if="!accountStore.accounts.length" class="gm-card">
      <div class="gm-empty">
        <img class="gm-brand-logo" :src="brandLogo" alt="GiteeMate" draggable="false" style="width: 48px; height: 48px; margin-bottom: 10px" />
        <h3 style="margin: 0 0 8px; font-size: 19px; color: var(--gm-text)">{{ t('dashboard.noAccountTitle') }}</h3>
        <p style="max-width: 520px; margin: 0 auto 14px">{{ t('dashboard.noAccountDesc') }}</p>
        <div class="gm-flex-wrap gm-flex" style="justify-content: center">
          <el-button type="primary" @click="router.push({ path: '/accounts', query: { add: '1' } })"><el-icon><Plus /></el-icon><span>{{ t('dashboard.addAccount') }}</span></el-button>
          <el-button @click="router.push('/help')">{{ t('dashboard.readDocs') }}</el-button>
        </div>
        <div class="gm-mt-16 gm-small gm-tertiary">{{ t('dashboard.quickStartDesc') }}</div>
      </div>
    </div>

    <template v-else>
      <div v-if="hasAlerts" class="gm-flex-col" style="gap: 8px">
        <div v-if="!ui.online" class="gm-alert-banner" role="status"><el-icon><Warning /></el-icon>{{ t('dashboard.offlineDesc') }}</div>
        <div v-if="account && account.status !== 'active'" class="gm-alert-banner danger" role="alert">
          <el-icon><Warning /></el-icon>
          <span class="gm-grow">{{ t('dashboard.accountInvalid') }}（{{ t(`account.statusLabel.${account.status}`) }}）· {{ t('dashboard.accountInvalidDesc') }}</span>
          <el-button size="small" type="danger" plain @click="router.push('/accounts')">{{ t('dashboard.openAccountInvalid') }}</el-button>
        </div>
        <div v-if="notifications.pollingPausedUntil > Date.now()" class="gm-alert-banner" role="status">
          <el-icon><Warning /></el-icon>{{ t('dashboard.rateLimitedDesc') }}
        </div>
        <div v-if="todoError" class="gm-alert-banner" role="status">
          <el-icon><Warning /></el-icon>{{ t('dashboard.partialFailed') }}
          <el-button text size="small" @click="refreshAll">{{ t('common.retry') }}</el-button>
        </div>
        <div v-if="settingsStore.settings.privacyMode" class="gm-alert-banner info">{{ t('dashboard.privacyHint') }}</div>
      </div>

      <div class="gm-stats-grid">
        <div v-for="stat in homeStats" :key="stat.key" class="gm-stat-card" role="button" tabindex="0" @click="stat.action()" @keydown.enter="stat.action()">
          <div class="gm-flex-between">
            <span class="gm-stat-label">{{ stat.label }}</span>
            <el-icon class="gm-muted"><component :is="stat.icon" /></el-icon>
          </div>
          <div class="gm-stat-value">{{ stat.value }}</div>
        </div>
      </div>

      <div class="gm-card">
        <div class="gm-card-title">{{ t('dashboard.quickActions') }}</div>
        <div class="gm-flex-wrap gm-flex" style="gap: 8px">
          <el-button @click="router.push('/repos')"><el-icon><FolderOpened /></el-icon><span>{{ t('dashboard.openRepos') }}</span></el-button>
          <el-button @click="ui.openCommandPalette(true)"><el-icon><Search /></el-icon><span>{{ t('dashboard.openCommand') }}</span></el-button>
          <el-button @click="router.push('/search')"><el-icon><Search /></el-icon><span>{{ t('dashboard.openSearch') }}</span></el-button>
          <el-button @click="router.push('/notifications')"><el-icon><Bell /></el-icon><span>{{ t('dashboard.openNotifications') }}</span></el-button>
          <el-button @click="router.push('/settings')"><el-icon><Setting /></el-icon><span>{{ t('dashboard.openSettings') }}</span></el-button>
        </div>
      </div>

      <div class="gm-dash-grid">
        <div class="gm-flex-col" style="gap: 16px; min-width: 0">
          <div id="dashboard-todo" class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.todoTitle') }}</span>
              <el-button text size="small" @click="router.push('/notifications')">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="todoLoading && !todoCount" class="gm-small gm-muted">{{ t('dashboard.sectionTodoLoading') }}</div>
            <div v-else-if="!todoCount" class="gm-empty" style="padding: 16px">
              <el-icon class="gm-empty-icon"><CircleCheck /></el-icon>
              <p style="margin: 0">{{ t('dashboard.sectionTodoEmpty') }}</p>
            </div>
            <div v-else class="gm-flex-col" style="gap: 12px">
              <div v-if="todoIssues.length">
                <div class="gm-small gm-tertiary gm-mb-8">{{ t('dashboard.todoIssues') }}（{{ todoIssues.length }}）</div>
                <div class="gm-list">
                  <div v-for="issue in todoIssues" :key="issue.id + issue.repoFullName" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openIssue(issue)" @keydown.enter="openIssue(issue)">
                    <div class="gm-grow">
                      <div class="gm-ellipsis" style="font-weight: 500">{{ issue.title }}</div>
                      <div class="gm-small gm-muted">{{ issue.repoFullName }} · {{ issue.number }} · {{ formatRelative(issue.updatedAt, settingsStore.locale) }}</div>
                    </div>
                    <span class="gm-chip primary">{{ t('issue.stateOpen') }}</span>
                  </div>
                </div>
              </div>
              <div v-if="todoPrs.length">
                <div class="gm-small gm-tertiary gm-mb-8">{{ t('dashboard.todoPrs') }}（{{ todoPrs.length }}）</div>
                <div class="gm-list">
                  <div v-for="item in todoPrs" :key="item.id" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openNotification(item)" @keydown.enter="openNotification(item)">
                    <div class="gm-grow">
                      <div class="gm-ellipsis" style="font-weight: 500">{{ item.title }}</div>
                      <div class="gm-small gm-muted">{{ item.repoFullName }} · {{ formatRelative(item.updatedAt || item.createdAt, settingsStore.locale) }}</div>
                    </div>
                    <span class="gm-chip info">{{ t('notify.typePullRequest') }}</span>
                  </div>
                </div>
              </div>
              <div v-if="todoMentions.length">
                <div class="gm-small gm-tertiary gm-mb-8">{{ t('dashboard.todoMentions') }}（{{ todoMentions.length }}）</div>
                <div class="gm-list">
                  <div v-for="item in todoMentions" :key="item.id" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openNotification(item)" @keydown.enter="openNotification(item)">
                    <div class="gm-grow">
                      <div class="gm-ellipsis" style="font-weight: 500">{{ item.title }}</div>
                      <div class="gm-small gm-muted gm-clamp-2">{{ item.repoFullName }} · {{ formatRelative(item.updatedAt || item.createdAt, settingsStore.locale) }}</div>
                    </div>
                    <span class="gm-chip warning">{{ t('notify.typeMention') }}</span>
                  </div>
                </div>
              </div>
              <div v-if="todoComments.length">
                <div class="gm-small gm-tertiary gm-mb-8">{{ t('dashboard.todoComments') }}（{{ todoComments.length }}）</div>
                <div class="gm-list">
                  <div v-for="item in todoComments" :key="item.id" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openNotification(item)" @keydown.enter="openNotification(item)">
                    <div class="gm-grow">
                      <div class="gm-ellipsis" style="font-weight: 500">{{ item.title }}</div>
                      <div class="gm-small gm-muted">{{ item.repoFullName }} · {{ formatRelative(item.updatedAt || item.createdAt, settingsStore.locale) }}</div>
                    </div>
                    <span class="gm-chip">{{ t('notify.typeComment') }}</span>
                  </div>
                </div>
              </div>
              <div v-if="todoFailedChecks.length">
                <div class="gm-small gm-tertiary gm-mb-8">{{ t('dashboard.todoFailedChecks') }}（{{ todoFailedChecks.length }}）</div>
                <div class="gm-list">
                  <div v-for="item in todoFailedChecks" :key="item.id" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openNotification(item)" @keydown.enter="openNotification(item)">
                    <div class="gm-grow">
                      <div class="gm-ellipsis" style="font-weight: 500">{{ item.title }}</div>
                      <div class="gm-small gm-muted">{{ item.repoFullName }}</div>
                    </div>
                    <span class="gm-chip danger">{{ t('dashboard.todoFailedChecks') }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.recentTitle') }}</span>
              <el-button text size="small" @click="router.push('/repos')">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="!recentRepos.length" class="gm-small gm-muted">{{ t('dashboard.sectionRecentEmpty') }}</div>
            <div v-else class="gm-repo-grid" style="grid-template-columns: repeat(auto-fill, minmax(260px, 1fr))">
              <RepoCard v-for="entry in recentRepos" :key="entry.id" :repo="entry.repo || { id: 0, owner: entry.repoFullName.split('/')[0], name: entry.repoFullName.split('/')[1], fullName: entry.repoFullName, htmlUrl: `https://gitee.com/${entry.repoFullName}`, cloneUrl: `https://gitee.com/${entry.repoFullName}.git`, defaultBranch: 'master', private: false, fork: false, archived: false }" @open="openRepo" />
            </div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.favoritesTitle') }}</span>
              <el-button text size="small" @click="router.push('/repos')">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="!favoriteEntries.length" class="gm-small gm-muted">{{ t('dashboard.sectionFavoritesEmpty') }}</div>
            <div v-else class="gm-repo-grid" style="grid-template-columns: repeat(auto-fill, minmax(260px, 1fr))">
              <RepoCard v-for="entry in favoriteEntries" :key="entry.id" :repo="entry.repo || { id: 0, owner: entry.repoFullName.split('/')[0], name: entry.repoFullName.split('/')[1], fullName: entry.repoFullName, htmlUrl: `https://gitee.com/${entry.repoFullName}`, cloneUrl: `https://gitee.com/${entry.repoFullName}.git`, defaultBranch: 'master', private: false, fork: false, archived: false }" @open="openRepo" />
            </div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.fileFavoritesTitle') }}</span>
              <span v-if="fileFavoriteEntries.length" class="gm-small gm-tertiary">{{ t('dashboard.fileFavoritesCount', { count: fileFavoriteEntries.length }) }}</span>
            </div>
            <div v-if="!fileFavoriteEntries.length" class="gm-small gm-muted">{{ t('dashboard.fileFavoritesEmpty') }}</div>
            <div v-else class="gm-flex-col" style="gap: 4px">
              <div v-for="fav in fileFavoriteEntries.slice(0, 8)" :key="fav.id" class="gm-flex" style="align-items: center; gap: 6px; min-width: 0">
                <button type="button" class="gm-link-btn gm-small gm-flex" style="align-items: center; gap: 5px; min-width: 0; flex: 1; text-align: left" :title="`${fav.repoFullName}/${fav.path}`" @click="openFileFavorite(fav)">
                  <el-icon><component :is="fav.kind === 'dir' ? Folder : Document" /></el-icon>
                  <span class="gm-ellipsis" style="font-weight: 500">{{ fav.name }}</span>
                  <span class="gm-chip">{{ fav.repoFullName }}</span>
                  <span v-if="fav.ref" class="gm-chip primary">{{ fav.ref }}</span>
                </button>
                <el-button size="small" text :title="t('code.unfavorite')" :aria-label="`${t('code.unfavorite')} ${fav.name}`" @click="removeFileFavorite(fav)">
                  <el-icon><Close /></el-icon>
                </el-button>
              </div>
            </div>
          </div>
        </div>

        <div class="gm-flex-col" style="gap: 16px; min-width: 0">
          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.downloadsTitle') }}</span>
              <el-button text size="small" @click="openDownloadPanel">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="!recentDownloads.length" class="gm-small gm-muted">{{ t('dashboard.sectionDownloadsEmpty') }}</div>
            <div v-else class="gm-flex-col" style="gap: 10px">
              <div v-for="task in recentDownloads" :key="task.id" style="min-width: 0">
                <div class="gm-flex-between" style="gap: 6px">
                  <span class="gm-ellipsis gm-small" style="font-weight: 500" :title="task.fileName">{{ task.fileName }}</span>
                  <span class="gm-chip" :class="task.status === 'success' ? 'success' : task.status === 'failed' ? 'danger' : task.status === 'downloading' ? 'primary' : 'warning'">{{ t(`download.status${task.status.charAt(0).toUpperCase()}${task.status.slice(1)}`) }}</span>
                </div>
                <el-progress :percentage="downloadPercent(task)" :show-text="false" :stroke-width="4" :status="task.status === 'failed' ? 'exception' : task.status === 'success' ? 'success' : undefined" style="margin-top: 4px" />
                <div class="gm-small gm-tertiary">{{ formatBytes(task.downloadedBytes) }}<template v-if="task.totalBytes"> / {{ formatBytes(task.totalBytes) }}</template></div>
              </div>
            </div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.localReposTitle') }}</span>
              <el-button text size="small" @click="router.push('/local-repos')">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="!recentLocalRepos.length" class="gm-small gm-muted">{{ t('dashboard.sectionLocalReposEmpty') }}</div>
            <div v-else class="gm-flex-col" style="gap: 8px">
              <div v-for="repo in recentLocalRepos" :key="repo.id" class="gm-flex-between" style="gap: 8px">
                <div class="gm-grow">
                  <div class="gm-small" style="font-weight: 500">{{ repo.repoFullName }}</div>
                  <div class="gm-small gm-tertiary gm-ellipsis" :class="{ 'gm-private': settingsStore.settings.privacyMode }" :title="repo.localPath">{{ repo.localPath }}</div>
                </div>
                <el-button size="small" @click="router.push({ path: '/local-repos', query: { id: repo.id } })">{{ t('git.openWorkspace') }}</el-button>
              </div>
            </div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('dashboard.recentOpsTitle') }}</span>
              <el-button text size="small" @click="router.push('/logs')">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="!recentOps.length" class="gm-small gm-muted">{{ t('dashboard.sectionRecentOpsEmpty') }}</div>
            <div v-else class="gm-flex-col" style="gap: 8px">
              <div v-for="entry in recentOps" :key="entry.id" class="gm-small">
                <div class="gm-flex-between" style="gap: 6px">
                  <span class="gm-ellipsis" style="font-weight: 500">{{ entry.action }}</span>
                  <span class="gm-tertiary">{{ formatRelative(entry.timestamp, settingsStore.locale) }}</span>
                </div>
                <div class="gm-muted gm-ellipsis" :title="entry.message">{{ entry.message }}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.gm-dash-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
@media (max-width: 1020px) {
  .gm-dash-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
