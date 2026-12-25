<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Star, StarFilled, Bell, BellFilled, Refresh, Box, FolderOpened, Link, Document, Share, Tickets, Setting, Connection, ArrowLeft, ArrowRight, CopyDocument, Warning } from '@element-plus/icons-vue'
import type { Commit, Repo, RepoContent } from '@/shared/types'
import { decodeBase64Utf8, formatDateTime, formatNumber, formatRelative, shortSha } from '@/shared/format'
import { cachedFetch } from '@/storage/cache'
import { toGiteeApiError } from '@/shared/errors'
import { compareRefs, fetchRepo, fetchRepoLanguages, fetchRepoReadme, fetchSubscription, fetchCommits, subscribeRepo, unsubscribeRepo } from '@/api/gitee'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { useRepoScopeStore } from '@/stores/repoScope'
import { useFavoriteActions } from '@/composables/useFavoriteActions'
import { openExternalUrl } from '@/platform/files'
import MarkdownView from '@/components/common/MarkdownView.vue'
import CopyText from '@/components/common/CopyText.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import RepoCode from '@/components/repo/RepoCode.vue'
import RepoBranches from '@/components/repo/RepoBranches.vue'
import RepoCommits from '@/components/repo/RepoCommits.vue'
import RepoIssues from '@/components/repo/RepoIssues.vue'
import RepoPulls from '@/components/repo/RepoPulls.vue'
import RepoReleases from '@/components/repo/RepoReleases.vue'
import RepoConfig from '@/components/repo/RepoConfig.vue'
import RepoLocalTab from '@/components/repo/RepoLocalTab.vue'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const ui = useUiStore()
const logStore = useLogStore()
const repoScope = useRepoScopeStore()
const { toggleFavorite } = useFavoriteActions()

const owner = computed(() => String(route.params.owner ?? ''))
const repoName = computed(() => String(route.params.repo ?? ''))
const fullName = computed(() => `${owner.value}/${repoName.value}`)

// 从仓库列表/收藏/工作台进入某个仓库后，同步为 Issue / Pull Request / Release 模块的共享仓库
watch(
  () => [accountStore.currentAccountId, fullName.value] as const,
  ([accountId, name]) => {
    if (accountId && owner.value && repoName.value && name.includes('/')) {
      if (repoScope.selected(accountId) !== name) repoScope.select(accountId, name)
    }
  },
  { immediate: true },
)

const repo = ref<Repo | null>(null)
const loading = ref(false)
const error = ref('')
const errorCode = ref('')
const fromCache = ref(false)
const cachedAt = ref<number | undefined>(undefined)
const stale = ref(false)
const refreshing = ref(false)

const readme = ref<string | null>(null)
const readmeLoading = ref(false)
const languages = ref<Array<{ name: string; bytes: number }>>([])
const recentCommits = ref<Commit[]>([])
const watched = ref<boolean | null>(null)
const subscriptionLoading = ref(false)
const subscriptionUnsupported = ref(false)

const forkCompare = ref<{ loading: boolean; ahead?: number; behind?: number; error?: string; checked: boolean }>({ loading: false, checked: false })

type TabKey = 'overview' | 'code' | 'branches' | 'commits' | 'issues' | 'pulls' | 'releases' | 'settings' | 'local'
const tabs = computed<Array<{ key: TabKey; label: string; icon: any }>>(() => [
  { key: 'overview', label: t('repo.overview'), icon: Document },
  { key: 'code', label: t('repo.code'), icon: FolderOpened },
  { key: 'branches', label: t('repo.branches'), icon: Share },
  { key: 'commits', label: t('repo.commits'), icon: Connection },
  { key: 'issues', label: t('repo.issues'), icon: Tickets },
  { key: 'pulls', label: t('repo.pulls'), icon: Share },
  { key: 'releases', label: t('repo.releases'), icon: Box },
  { key: 'settings', label: t('repo.settingsTab'), icon: Setting },
  { key: 'local', label: t('repo.localTab'), icon: Connection },
])

const activeTab = computed<TabKey>(() => {
  const tab = String(route.query.tab ?? 'overview')
  return (tabs.value.some((item) => item.key === tab) ? tab : 'overview') as TabKey
})

/** 非概览 Tab 使用紧凑仓库头部，给文件 / 列表内容留出更多纵向空间 */
const compactHeader = computed(() => activeTab.value !== 'overview')

/** 标签栏横向滚动：切换标签或仓库后，把当前标签滚动到可视区域内 */
const tabsRef = ref<HTMLElement | null>(null)
const tabsOverflow = ref(false)
const tabsCanLeft = ref(false)
const tabsCanRight = ref(false)
let tabsResizeObserver: ResizeObserver | null = null

function ensureActiveTabVisible() {
  const el = tabsRef.value
  if (!el) return
  const active = el.querySelector<HTMLElement>('.gm-tab.active')
  if (!active) return
  const box = el.getBoundingClientRect()
  const rect = active.getBoundingClientRect()
  if (rect.left < box.left) {
    el.scrollLeft = Math.max(0, el.scrollLeft - (box.left - rect.left) - 12)
  } else if (rect.right > box.right) {
    el.scrollLeft += rect.right - box.right + 12
  }
  updateTabsScrollState()
}

/** 计算标签栏是否溢出以及左右是否还能滚动，用于显示左右翻页箭头 */
function updateTabsScrollState() {
  const el = tabsRef.value
  if (!el) {
    tabsOverflow.value = false
    tabsCanLeft.value = false
    tabsCanRight.value = false
    return
  }
  const max = el.scrollWidth - el.clientWidth
  tabsOverflow.value = max > 1
  tabsCanLeft.value = el.scrollLeft > 2
  tabsCanRight.value = el.scrollLeft < max - 2
}

function scrollTabsBy(direction: -1 | 1) {
  const el = tabsRef.value
  if (!el) return
  el.scrollLeft += direction * Math.max(140, Math.round(el.clientWidth * 0.7))
  updateTabsScrollState()
}

function bindTabsObserver() {
  tabsResizeObserver?.disconnect()
  tabsResizeObserver = null
  const el = tabsRef.value
  if (el && typeof ResizeObserver !== 'undefined') {
    tabsResizeObserver = new ResizeObserver(() => updateTabsScrollState())
    tabsResizeObserver.observe(el)
  }
  updateTabsScrollState()
}

function onWindowResize() {
  updateTabsScrollState()
}

/* 箭头出现/消失会改变标签栏可视宽度，需要再校正一次当前标签位置 */
watch(tabsOverflow, (overflow) => {
  if (overflow) void nextTick(() => ensureActiveTabVisible())
})

watch(
  [activeTab, compactHeader, () => repo.value?.fullName, tabsRef],
  () => {
    void nextTick(() => {
      ensureActiveTabVisible()
      bindTabsObserver()
    })
  },
  { flush: 'post' },
)

onBeforeUnmount(() => {
  tabsResizeObserver?.disconnect()
  tabsResizeObserver = null
  window.removeEventListener('resize', onWindowResize)
})

const account = computed(() => accountStore.currentAccount)
const canWrite = computed(() => {
  if (!repo.value) return false
  if (repo.value.permission) return repo.value.permission.push
  return !!account.value && repo.value.owner.toLowerCase() === account.value.login.toLowerCase()
})
const canAdmin = computed(() => {
  if (!repo.value) return false
  if (repo.value.permission) return repo.value.permission.admin
  return !!account.value && repo.value.owner.toLowerCase() === account.value.login.toLowerCase()
})
const isFav = computed(() => (accountStore.currentAccountId && repo.value ? library.isFavorite(accountStore.currentAccountId, repo.value.fullName) : false))

function ttlMs(): number {
  const minutes = account.value?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

async function onRepoDeleted() {
  const accountId = accountStore.currentAccountId
  if (accountId) {
    if (repoScope.selected(accountId) === fullName.value) repoScope.clear(accountId)
    try {
      await library.removeFavorite(accountId, fullName.value)
    } catch {
      // 忽略清理收藏失败，继续返回仓库列表
    }
  }
  void router.replace('/repos')
}

function setTab(tab: TabKey) {
  const query: Record<string, string> = {}
  if (tab !== 'overview') query.tab = tab
  void router.push({ path: route.path, query })
}

function goToQuery(tab: TabKey, extra: Record<string, string> = {}) {
  const query: Record<string, string> = {}
  if (tab !== 'overview') query.tab = tab
  Object.assign(query, extra)
  void router.push({ path: route.path, query })
}

async function loadRepo(force = false) {
  const accountId = accountStore.currentAccountId
  if (!accountId || !owner.value || !repoName.value) return
  error.value = ''
  errorCode.value = ''
  if (force) refreshing.value = true
  else if (!repo.value) loading.value = true
  try {
    const result = await cachedFetch<Repo>({
      accountId,
      resource: 'repo',
      repoFullName: fullName.value,
      query: {},
      ttlMs: ttlMs(),
      force,
      allowStale: true,
      fetcher: () => fetchRepo(accountId, owner.value, repoName.value),
    })
    repo.value = result.data
    fromCache.value = result.fromCache
    cachedAt.value = result.cachedAt
    stale.value = result.stale
    if (result.stale && result.error) {
      error.value = result.error.message
      errorCode.value = result.error.code
    }
    if (result.data) {
      void library.recordVisit(result.data, accountId)
      void loadSupplementary(force)
      void loadSubscription()
    }
  } catch (err) {
    const apiError = toGiteeApiError(err)
    error.value = apiError.message
    errorCode.value = apiError.code
    if (!repo.value) repo.value = null
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

async function loadSubscription() {
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  subscriptionUnsupported.value = false
  try {
    watched.value = await fetchSubscription(accountId, owner.value, repoName.value)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    watched.value = null
    if (apiError.code === 'NOT_FOUND' || apiError.code === 'FORBIDDEN' || apiError.code === 'UNSUPPORTED') subscriptionUnsupported.value = true
  }
}

async function loadSupplementary(force = false) {
  const accountId = accountStore.currentAccountId
  if (!accountId || !repo.value) return
  readmeLoading.value = true
  const ref = repo.value.defaultBranch || 'master'
  const [readmeRes, langRes, commitRes] = await Promise.allSettled([
    // README 缺失时接口返回 404，缓存结果（含 null）避免反复请求刷出控制台 404
    cachedFetch<RepoContent | null>({
      accountId,
      resource: 'readme',
      repoFullName: fullName.value,
      query: { ref },
      ttlMs: ttlMs(),
      force,
      allowStale: true,
      fetcher: () => fetchRepoReadme(accountId, owner.value, repoName.value, ref),
    }).then((result) => result.data),
    fetchRepoLanguages(accountId, owner.value, repoName.value),
    fetchCommits(accountId, owner.value, repoName.value, { sha: ref, page: 1, perPage: 5 }),
  ])
  if (readmeRes.status === 'fulfilled') {
    const content = readmeRes.value
    if (content?.content) {
      readme.value = content.encoding === 'base64' ? decodeBase64Utf8(content.content) : content.content
    } else {
      readme.value = null
    }
  } else {
    readme.value = null
  }
  readmeLoading.value = false
  if (langRes.status === 'fulfilled') languages.value = langRes.value
  if (commitRes.status === 'fulfilled') recentCommits.value = commitRes.value.items.slice(0, 5)
}

async function toggleWatch() {
  const accountId = accountStore.currentAccountId
  if (!accountId || !repo.value) return
  subscriptionLoading.value = true
  try {
    if (watched.value) {
      await unsubscribeRepo(accountId, owner.value, repoName.value)
      watched.value = false
      ui.success(t('repo.unsubscribed'))
    } else {
      await subscribeRepo(accountId, owner.value, repoName.value)
      watched.value = true
      ui.success(t('repo.subscriptionSuccess'))
    }
    await logStore.logOperation({ module: 'repo', action: watched.value ? 'repo.subscribe' : 'repo.unsubscribe', result: 'success', message: `${watched.value ? '订阅' : '取消订阅'}仓库 ${fullName.value}`, accountId })
  } catch (err) {
    const apiError = toGiteeApiError(err)
    if (apiError.code === 'NOT_FOUND' || apiError.code === 'FORBIDDEN' || apiError.code === 'UNSUPPORTED') {
      subscriptionUnsupported.value = true
      ui.warn(t('repo.subscriptionUnsupported'))
    } else {
      ui.error(apiError.message)
    }
  } finally {
    subscriptionLoading.value = false
  }
}

async function checkForkSync() {
  const accountId = accountStore.currentAccountId
  if (!accountId || !repo.value?.parent) return
  forkCompare.value = { loading: true, checked: true }
  try {
    const upstreamBranch = repo.value.parent.defaultBranch || 'master'
    const result = await compareRefs(accountId, owner.value, repoName.value, upstreamBranch, repo.value.defaultBranch)
    forkCompare.value = { loading: false, checked: true, ahead: result.aheadBy, behind: result.behindBy }
  } catch (err) {
    forkCompare.value = { loading: false, checked: true, error: toGiteeApiError(err).message }
  }
}

const languageTotal = computed(() => languages.value.reduce((sum, item) => sum + item.bytes, 0) || 1)
const languageColors = ['#f1e05a', '#3572A5', '#e34c26', '#563d7c', '#178600', '#3178c6', '#b07219', '#701516', '#2b7489', '#00ADD8']

function openGitee() {
  if (repo.value) void openExternalUrl(repo.value.htmlUrl)
}

function retry() {
  void loadRepo(true)
}

watch(
  () => fullName.value,
  () => {
    repo.value = null
    readme.value = null
    languages.value = []
    recentCommits.value = []
    watched.value = null
    forkCompare.value = { loading: false, checked: false }
    void loadRepo(false)
  },
)

watch(
  () => accountStore.currentAccountId,
  () => {
    void loadRepo(false)
  },
)

onMounted(async () => {
  window.addEventListener('resize', onWindowResize)
  await library.init()
  await loadRepo(false)
})
</script>

<template>
  <div class="gm-page" :class="{ 'gm-repo-compact': compactHeader }">
    <div v-if="!compactHeader" class="gm-flex-wrap gm-flex" style="align-items: center; gap: 2px 12px">
      <el-button text size="small" @click="router.push('/repos')"><el-icon><ArrowLeft /></el-icon><span>{{ t('repo.backToRepos') }}</span></el-button>
      <span v-if="repo && fromCache && !loading && !(stale && error)" class="gm-small gm-tertiary">{{ t('repo.cachedNotice') }}<template v-if="cachedAt"> · {{ t('common.cachedAt', { time: formatDateTime(cachedAt, settingsStore.locale) }) }}</template></span>
    </div>

    <StateBlock v-if="loading && !repo" :loading="true" :loading-text="t('common.loading')" />
    <div v-else-if="!repo" class="gm-card">
      <StateBlock :error="error || t('repo.notFound')" :error-code="errorCode" @retry="retry">
        <template #empty />
      </StateBlock>
      <div class="gm-flex-wrap gm-flex" style="justify-content: center">
        <el-button @click="router.push('/repos')">{{ t('repo.backToRepos') }}</el-button>
        <el-button @click="openExternalUrl(`https://gitee.com/${fullName}`)">{{ t('common.viewOnGitee') }}</el-button>
      </div>
    </div>

    <template v-else>
      <div v-if="stale && error" class="gm-alert-banner" role="status">
        <el-icon><Warning /></el-icon>{{ t('common.staleCache') }}：{{ error }}
        <el-button text size="small" @click="retry">{{ t('common.retry') }}</el-button>
      </div>
      <div v-if="compactHeader" class="gm-detail-compact">
        <div class="gm-detail-compact-row">
          <div class="gm-flex-wrap gm-flex" style="align-items: center; gap: 6px; min-width: 0; flex: 1">
            <el-button text size="small" style="flex: none; padding: 2px 4px" :title="t('repo.backToRepos')" :aria-label="t('repo.backToRepos')" @click="router.push('/repos')">
              <el-icon><ArrowLeft /></el-icon>
              <span class="gm-desktop-only">{{ t('repo.backToRepos') }}</span>
            </el-button>
            <el-icon :size="18" style="color: var(--gm-text-secondary); flex: none"><FolderOpened /></el-icon>
            <span class="gm-detail-compact-name gm-break"><span class="gm-muted" style="font-weight: 400">{{ repo.owner }} / </span>{{ repo.humanName || repo.name }}</span>
            <span class="gm-chip" :class="repo.private ? 'warning' : 'success'">{{ repo.private ? t('repo.private') : t('repo.public') }}</span>
            <span v-if="repo.fork" class="gm-chip info">{{ t('repo.forked') }}</span>
            <span v-if="repo.archived" class="gm-chip danger">{{ t('repo.archived') }}</span>
            <span v-if="repo.organization" class="gm-chip">{{ repo.organization }}</span>
            <span class="gm-small gm-tertiary gm-desktop-only">{{ t('repo.defaultBranch') }}：<span class="gm-mono">{{ repo.defaultBranch }}</span></span>
            <span
              v-if="fromCache && !loading && !(stale && error)"
              class="gm-chip gm-desktop-only"
              :title="cachedAt ? t('common.cachedAt', { time: formatDateTime(cachedAt, settingsStore.locale) }) : t('repo.cachedNotice')"
            >
              {{ t('repo.cachedShort') }}
            </span>
          </div>
          <div class="gm-flex-wrap gm-flex" style="gap: 6px; align-items: center">
            <el-tooltip :content="isFav ? t('repo.unfavorite') : t('repo.favorite')" placement="top">
              <el-button size="small" circle :aria-label="isFav ? t('repo.unfavorite') : t('repo.favorite')" @click="toggleFavorite(repo)">
                <el-icon :style="isFav ? 'color: #e6a23c' : ''"><component :is="isFav ? StarFilled : Star" /></el-icon>
              </el-button>
            </el-tooltip>
            <el-tooltip v-if="!subscriptionUnsupported" :content="watched ? t('repo.subscribed') : t('repo.subscribe')" placement="top">
              <el-button size="small" circle :loading="subscriptionLoading" :type="watched ? 'success' : 'default'" :plain="watched" :aria-label="watched ? t('repo.subscribed') : t('repo.subscribe')" @click="toggleWatch">
                <el-icon><component :is="watched ? BellFilled : Bell" /></el-icon>
              </el-button>
            </el-tooltip>
            <el-tooltip :content="t('repo.refresh')" placement="top">
              <el-button size="small" circle :loading="refreshing" :aria-label="t('repo.refresh')" @click="retry"><el-icon><Refresh /></el-icon></el-button>
            </el-tooltip>
            <el-tooltip :content="t('common.openInGitee')" placement="top">
              <el-button size="small" circle :aria-label="t('common.openInGitee')" @click="openGitee"><el-icon><Link /></el-icon></el-button>
            </el-tooltip>
          </div>
        </div>
        <div class="gm-tabs-wrap">
          <button v-if="tabsOverflow && tabsCanLeft" type="button" class="gm-tabs-arrow left" :aria-label="t('repo.tabsScrollLeft')" :title="t('repo.tabsScrollLeft')" @click="scrollTabsBy(-1)">
            <el-icon><ArrowLeft /></el-icon>
          </button>
          <div ref="tabsRef" class="gm-tabs" role="tablist" @scroll.passive="updateTabsScrollState">
            <button v-for="tab in tabs" :key="tab.key" class="gm-tab" :class="{ active: activeTab === tab.key }" role="tab" :aria-selected="activeTab === tab.key" @click="setTab(tab.key)">
              <el-icon><component :is="tab.icon" /></el-icon>
              <span>{{ tab.label }}</span>
            </button>
          </div>
          <button v-if="tabsOverflow && tabsCanRight" type="button" class="gm-tabs-arrow right" :aria-label="t('repo.tabsScrollRight')" :title="t('repo.tabsScrollRight')" @click="scrollTabsBy(1)">
            <el-icon><ArrowRight /></el-icon>
          </button>
        </div>
      </div>

      <div v-else class="gm-detail-header">
        <div class="gm-detail-title-row">
          <el-icon :size="22" style="color: var(--gm-text-secondary); margin-top: 2px"><FolderOpened /></el-icon>
          <h2 class="gm-detail-title gm-break">
            <span class="gm-muted" style="font-weight: 400">{{ repo.owner }} / </span>{{ repo.humanName || repo.name }}
          </h2>
          <div class="gm-flex-wrap gm-flex" style="gap: 4px">
            <span class="gm-chip" :class="repo.private ? 'warning' : 'success'">{{ repo.private ? t('repo.private') : t('repo.public') }}</span>
            <span v-if="repo.fork" class="gm-chip info">{{ t('repo.forked') }}</span>
            <span v-if="repo.archived" class="gm-chip danger">{{ t('repo.archived') }}</span>
            <span v-if="repo.organization" class="gm-chip">{{ repo.organization }}</span>
          </div>
        </div>
        <p v-if="repo.description" style="margin: 0; color: var(--gm-text-secondary)">{{ repo.description }}</p>
        <div class="gm-detail-meta">
          <span><el-icon><Share /></el-icon>{{ t('repo.defaultBranch') }}：<span class="gm-mono">{{ repo.defaultBranch }}</span></span>
          <span v-if="repo.language">{{ t('repo.language') }}：{{ repo.language }}</span>
          <span v-if="repo.license">{{ t('repo.license') }}：{{ repo.license }}</span>
          <span><el-icon><Star /></el-icon>{{ t('repo.stars') }} {{ repo.starCount !== undefined ? formatNumber(repo.starCount, settingsStore.locale) : t('common.noData') }}</span>
          <span>{{ t('repo.forks') }} {{ repo.forkCount !== undefined ? formatNumber(repo.forkCount, settingsStore.locale) : t('common.noData') }}</span>
          <span>{{ t('repo.openIssues') }} {{ repo.openIssuesCount !== undefined ? formatNumber(repo.openIssuesCount, settingsStore.locale) : t('common.noData') }}</span>
          <span v-if="repo.updatedAt">{{ t('repo.updated') }} {{ formatRelative(repo.updatedAt, settingsStore.locale) }}</span>
        </div>
        <div class="gm-flex-wrap gm-flex">
          <el-button size="small" @click="toggleFavorite(repo)">
            <el-icon :style="isFav ? 'color: #e6a23c' : ''"><component :is="isFav ? StarFilled : Star" /></el-icon>
            <span>{{ isFav ? t('repo.unfavorite') : t('repo.favorite') }}</span>
          </el-button>
          <el-button v-if="!subscriptionUnsupported" size="small" :loading="subscriptionLoading" :type="watched ? 'success' : 'default'" plain @click="toggleWatch">
            <el-icon><component :is="watched ? BellFilled : Bell" /></el-icon><span>{{ watched ? t('repo.subscribed') : t('repo.subscribe') }}</span>
          </el-button>
          <span v-else class="gm-chip">{{ t('repo.subscriptionUnsupported') }}</span>
          <el-button size="small" :loading="refreshing" @click="retry"><el-icon><Refresh /></el-icon><span>{{ t('repo.refresh') }}</span></el-button>
          <el-button size="small" @click="openGitee"><el-icon><Link /></el-icon><span>{{ t('common.openInGitee') }}</span></el-button>
        </div>
        <div class="gm-flex-col" style="gap: 6px">
          <div class="gm-flex" style="min-width: 0">
            <span class="gm-chip" style="flex-shrink: 0">{{ t('repo.httpsUrl') }}</span>
            <span class="gm-mono gm-small gm-break gm-grow">{{ repo.cloneUrl }}</span>
            <CopyText :text="repo.cloneUrl" icon-only />
          </div>
          <div v-if="repo.sshUrl" class="gm-flex" style="min-width: 0">
            <span class="gm-chip" style="flex-shrink: 0">{{ t('repo.sshUrl') }}</span>
            <span class="gm-mono gm-small gm-break gm-grow">{{ repo.sshUrl }}</span>
            <CopyText :text="repo.sshUrl" icon-only />
          </div>
        </div>
      </div>

      <div v-if="!compactHeader" class="gm-card gm-card-flush">
        <div class="gm-tabs-wrap">
          <button v-if="tabsOverflow && tabsCanLeft" type="button" class="gm-tabs-arrow left" :aria-label="t('repo.tabsScrollLeft')" :title="t('repo.tabsScrollLeft')" @click="scrollTabsBy(-1)">
            <el-icon><ArrowLeft /></el-icon>
          </button>
          <div ref="tabsRef" class="gm-tabs" style="padding: 0 8px" role="tablist" @scroll.passive="updateTabsScrollState">
            <button v-for="tab in tabs" :key="tab.key" class="gm-tab" :class="{ active: activeTab === tab.key }" role="tab" :aria-selected="activeTab === tab.key" @click="setTab(tab.key)">
              <el-icon><component :is="tab.icon" /></el-icon>
              <span>{{ tab.label }}</span>
            </button>
          </div>
          <button v-if="tabsOverflow && tabsCanRight" type="button" class="gm-tabs-arrow right" :aria-label="t('repo.tabsScrollRight')" :title="t('repo.tabsScrollRight')" @click="scrollTabsBy(1)">
            <el-icon><ArrowRight /></el-icon>
          </button>
        </div>
      </div>

      <!-- 概览 -->
      <div v-if="activeTab === 'overview'" class="gm-detail-grid">
        <div class="gm-flex-col" style="gap: 16px; min-width: 0">
          <div class="gm-card">
            <div class="gm-card-title">
              <span><el-icon><Document /></el-icon> {{ t('repo.readme') }}</span>
            </div>
            <div v-if="readmeLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
            <MarkdownView v-else-if="readme" :source="readme" :base-url="`https://gitee.com/${repo.fullName}/raw/${repo.defaultBranch}/`" :empty-text="t('repo.noReadme')" outline :outline-title="t('common.outline')" />
            <div v-else class="gm-small gm-muted">{{ t('repo.noReadme') }}</div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('repo.latestCommit') }}</span>
              <el-button text size="small" @click="goToQuery('commits')">{{ t('dashboard.viewAll') }}</el-button>
            </div>
            <div v-if="!recentCommits.length" class="gm-small gm-muted">{{ t('commit.empty') }}</div>
            <div v-else class="gm-list" style="gap: 6px">
              <div v-for="commit in recentCommits" :key="commit.sha" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="goToQuery('commits', { sha: commit.sha })" @keydown.enter="goToQuery('commits', { sha: commit.sha })">
                <div class="gm-grow" style="min-width: 0">
                  <div class="gm-ellipsis" style="font-weight: 500">{{ commit.message.split('\n')[0] }}</div>
                  <div class="gm-small gm-muted gm-mt-8">{{ commit.authorName }} · {{ formatRelative(commit.authoredAt, settingsStore.locale) }}</div>
                </div>
                <span class="gm-mono gm-small gm-tertiary">{{ shortSha(commit.sha) }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="gm-flex-col" style="gap: 16px; min-width: 0">
          <div class="gm-card">
            <div class="gm-card-title">{{ t('repo.quickStats') }}</div>
            <dl class="gm-meta-grid">
              <div><dt>{{ t('repo.stars') }}</dt><dd>{{ repo.starCount ?? '—' }}</dd></div>
              <div><dt>{{ t('repo.forks') }}</dt><dd>{{ repo.forkCount ?? '—' }}</dd></div>
              <div><dt>{{ t('repo.openIssues') }}</dt><dd>{{ repo.openIssuesCount ?? '—' }}</dd></div>
              <div><dt>{{ t('repo.watchers') }}</dt><dd>{{ repo.watcherCount ?? '—' }}</dd></div>
              <div><dt>{{ t('repo.created') }}</dt><dd>{{ formatDateTime(repo.createdAt, settingsStore.locale) }}</dd></div>
              <div><dt>{{ t('repo.updated') }}</dt><dd>{{ formatDateTime(repo.updatedAt, settingsStore.locale) }}</dd></div>
              <div><dt>{{ t('repo.pushed') }}</dt><dd>{{ formatDateTime(repo.pushedAt, settingsStore.locale) }}</dd></div>
              <div><dt>{{ t('repo.owner') }}</dt><dd>{{ repo.owner }}</dd></div>
            </dl>
            <div v-if="languages.length" class="gm-mt-12">
              <div class="gm-small gm-muted gm-mb-8">{{ t('repo.languages') }}</div>
              <div style="display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--gm-border)">
                <span v-for="(lang, idx) in languages.slice(0, 8)" :key="lang.name" :style="{ width: `${(lang.bytes / languageTotal) * 100}%`, background: languageColors[idx % languageColors.length] }" />
              </div>
              <div class="gm-flex-wrap gm-flex gm-mt-8" style="gap: 4px 10px">
                <span v-for="(lang, idx) in languages.slice(0, 6)" :key="lang.name" class="gm-small">
                  <i class="gm-dot" :style="{ background: languageColors[idx % languageColors.length] }" />
                  {{ lang.name }} {{ ((lang.bytes / languageTotal) * 100).toFixed(1) }}%
                </span>
              </div>
            </div>
          </div>

          <div v-if="repo.fork && repo.parent" class="gm-card">
            <div class="gm-card-title">{{ t('repo.forkSync') }}</div>
            <div class="gm-small gm-muted gm-mb-8">
              {{ t('repo.parentRepo') }}：<a :href="repo.parent.htmlUrl" target="_blank" rel="noopener noreferrer" @click.prevent="openExternalUrl(repo.parent.htmlUrl || '')">{{ repo.parent.fullName }}</a>
            </div>
            <div v-if="forkCompare.loading" class="gm-small gm-muted">{{ t('repo.forkSyncChecking') }}</div>
            <template v-else-if="forkCompare.checked">
              <div v-if="forkCompare.ahead !== undefined" class="gm-alert-banner info">
                {{ t('repo.forkSyncResult', { ahead: forkCompare.ahead ?? 0, behind: forkCompare.behind ?? 0 }) }}
              </div>
              <div v-else class="gm-alert-banner">
                <el-icon><Warning /></el-icon>{{ t('repo.forkSyncUnavailable') }}
              </div>
            </template>
            <div class="gm-flex-wrap gm-flex gm-mt-8">
              <el-button size="small" :loading="forkCompare.loading" @click="checkForkSync">{{ t('repo.forkSyncCheck') }}</el-button>
              <el-button size="small" @click="openExternalUrl(repo.parent.htmlUrl || repo.htmlUrl)">{{ t('common.viewOnGitee') }}</el-button>
            </div>
            <div class="gm-small gm-tertiary gm-mt-8">{{ t('repo.forkSyncHint') }}</div>
          </div>

          <div class="gm-card">
            <div class="gm-card-title">{{ t('repo.quickLinks') }}</div>
            <div class="gm-flex-wrap gm-flex">
              <el-button size="small" @click="goToQuery('code')">{{ t('repo.code') }}</el-button>
              <el-button size="small" @click="goToQuery('issues')">{{ t('repo.issues') }}</el-button>
              <el-button size="small" @click="goToQuery('pulls')">{{ t('repo.pulls') }}</el-button>
              <el-button size="small" @click="goToQuery('releases')">{{ t('repo.releases') }}</el-button>
              <el-button size="small" @click="goToQuery('settings')">{{ t('repo.settingsTab') }}</el-button>
              <el-button size="small" @click="goToQuery('local')">{{ t('repo.localTab') }}</el-button>
            </div>
          </div>
        </div>
      </div>

      <!-- 代码 -->
      <RepoCode v-else-if="activeTab === 'code'" :owner="owner" :repo-name="repoName" :repo-info="repo" :can-write="canWrite" />
      <RepoBranches v-else-if="activeTab === 'branches'" :owner="owner" :repo-name="repoName" :repo-info="repo" :can-write="canWrite" :can-admin="canAdmin" />
      <RepoCommits v-else-if="activeTab === 'commits'" :owner="owner" :repo-name="repoName" :repo-info="repo" />
      <RepoIssues v-else-if="activeTab === 'issues'" :owner="owner" :repo-name="repoName" :repo-info="repo" :can-write="canWrite" />
      <RepoPulls v-else-if="activeTab === 'pulls'" :owner="owner" :repo-name="repoName" :repo-info="repo" :can-write="canWrite" />
      <RepoReleases v-else-if="activeTab === 'releases'" :owner="owner" :repo-name="repoName" :repo-info="repo" :can-write="canWrite" />
      <RepoConfig v-else-if="activeTab === 'settings'" :owner="owner" :repo-name="repoName" :repo-info="repo" :can-admin="canAdmin" @updated="loadRepo(true)" @deleted="onRepoDeleted" />
      <RepoLocalTab v-else-if="activeTab === 'local'" :repo-info="repo" @updated="loadRepo(true)" />
    </template>
  </div>
</template>

<style scoped>
.gm-repo-compact {
  gap: 10px;
}
.gm-detail-compact {
  background: var(--gm-surface);
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  box-shadow: var(--gm-shadow);
  overflow: hidden;
  min-width: 0;
}
.gm-detail-compact-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  flex-wrap: wrap;
  padding: 7px 12px;
}
.gm-detail-compact-name {
  font-size: 15px;
  font-weight: 650;
  line-height: 1.4;
  min-width: 0;
}
.gm-tabs-wrap {
  display: flex;
  align-items: stretch;
  min-width: 0;
}
.gm-tabs-wrap > .gm-tabs {
  flex: 1 1 auto;
  min-width: 0;
}
.gm-tabs-arrow {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  padding: 0;
  border: none;
  border-bottom: 1px solid var(--gm-border);
  background: var(--gm-surface-2);
  color: var(--gm-text-secondary);
  cursor: pointer;
  font-size: 13px;
}
.gm-tabs-arrow:hover {
  color: var(--gm-primary);
  background: var(--gm-primary-soft);
}
.gm-tabs-arrow.left {
  border-right: 1px solid var(--gm-border);
}
.gm-tabs-arrow.right {
  border-left: 1px solid var(--gm-border);
}
.gm-detail-compact .gm-tabs {
  padding: 0 8px;
}
.gm-detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
@media (max-width: 980px) {
  .gm-detail-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 640px) {
  .gm-repo-compact {
    gap: 8px;
  }
  .gm-detail-compact-row {
    padding: 5px 8px;
    gap: 4px 6px;
    flex-wrap: nowrap;
  }
  .gm-detail-compact-row .gm-chip {
    display: none;
  }
  .gm-detail-compact-name {
    font-size: 14px;
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .gm-detail-compact .gm-tabs {
    padding: 0 4px;
  }
  .gm-detail-compact .gm-tab {
    padding: 6px 8px;
    font-size: 13px;
    gap: 4px;
  }
  .gm-detail-compact .gm-tab .el-icon {
    display: none;
  }
}
</style>
