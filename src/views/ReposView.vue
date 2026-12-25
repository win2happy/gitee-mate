<script setup lang="ts">
import { computed, onMounted, reactive, ref, toRefs, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Refresh, Search, Plus } from '@element-plus/icons-vue'
import type { Repo, RepoSortField, SortDirection } from '@/shared/types'
import { formatDateTime } from '@/shared/format'
import { fetchOrgRepos, fetchUserOrgs, fetchUserRepos } from '@/api/gitee'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { usePagedList } from '@/composables/usePagedList'
import { usePersistentState } from '@/composables/usePersistentState'
import { invalidateCache } from '@/storage/cache'
import RepoCard from '@/components/repo/RepoCard.vue'
import CreateRepoDialog from '@/components/repo/CreateRepoDialog.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import LoadMore from '@/components/common/LoadMore.vue'

const { t } = useI18n()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const ui = useUiStore()

const defaultRepoFilters = () => ({
  keyword: '',
  visibility: 'all' as 'all' | 'public' | 'private',
  affiliation: '',
  org: '',
  sort: (accountStore.currentAccount?.defaultRepoSort || 'updated') as RepoSortField,
  direction: 'desc' as SortDirection,
  forkFilter: 'all' as 'all' | 'fork' | 'source',
  archivedFilter: 'all' as 'all' | 'archived' | 'active',
  languageFilter: '',
  updatedWithin: 'any' as 'any' | '1' | '7' | '30',
  favoritesOnly: false,
  favoriteGroup: '__all__',
})
const repoFilters = reactive(defaultRepoFilters())
usePersistentState(() => `${accountStore.currentAccountId || 'guest'}:repo-filters`, repoFilters, defaultRepoFilters)
const {
  keyword,
  visibility,
  affiliation,
  org,
  sort,
  direction,
  forkFilter,
  archivedFilter,
  languageFilter,
  updatedWithin,
  favoritesOnly,
  favoriteGroup,
} = toRefs(repoFilters)
const keywordInput = ref(keyword.value)
const showFilters = ref(false)
const createOpen = ref(false)
interface OrgOption {
  login: string
  name?: string
  avatarUrl?: string
}
const orgs = ref<OrgOption[]>([])
const orgOptions = computed(() => orgs.value.map((o) => o.login))
const pullDistance = ref(0)
const pulling = ref(false)
let touchStartY = 0
let touchStartScrollTop = 0

const ttlMs = () => {
  const account = accountStore.currentAccount
  const minutes = account?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

const list = usePagedList<Repo, { visibility: string; affiliation: string; org: string; sort: string; direction: string; q: string }>({
  accountId: () => accountStore.currentAccountId,
  resource: 'repos',
  query: () => ({
    visibility: visibility.value,
    affiliation: affiliation.value,
    org: org.value.trim(),
    sort: sort.value,
    direction: direction.value,
    q: keyword.value.trim(),
  }),
  perPage: () => settingsStore.pageSize,
  ttlMs,
  enabled: () => !favoritesOnly.value,
  fetcher: async ({ accountId, query, page, perPage }) => {
    if (query.org) {
      return fetchOrgRepos(accountId, query.org, { page, perPage, type: query.visibility === 'all' ? undefined : query.visibility })
    }
    const result = await fetchUserRepos(accountId, {
      visibility: query.visibility as 'all' | 'public' | 'private',
      affiliation: query.affiliation || undefined,
      sort: query.sort,
      direction: query.direction as SortDirection,
      q: query.q || undefined,
      page,
      perPage,
    })
    return { items: result.items, hasMore: result.hasMore, total: result.total }
  },
  watchKey: () =>
    JSON.stringify([
      accountStore.currentAccountId,
      visibility.value,
      affiliation.value,
      org.value.trim(),
      sort.value,
      direction.value,
      keyword.value.trim(),
      favoritesOnly.value,
      settingsStore.pageSize,
    ]),
})

function applyClientFilters(items: Repo[]): Repo[] {
  const cutoff = updatedWithin.value === 'any' ? 0 : Date.now() - Number(updatedWithin.value) * 24 * 3600 * 1000
  const q = keyword.value.trim().toLowerCase()
  const lang = languageFilter.value.trim().toLowerCase()
  let filtered = items.filter((repo) => {
    if (forkFilter.value === 'fork' && !repo.fork) return false
    if (forkFilter.value === 'source' && repo.fork) return false
    if (archivedFilter.value === 'archived' && !repo.archived) return false
    if (archivedFilter.value === 'active' && repo.archived) return false
    if (lang && (repo.language ?? '').toLowerCase() !== lang) return false
    if (cutoff) {
      const time = Date.parse(repo.pushedAt || repo.updatedAt || '')
      if (!Number.isFinite(time) || time < cutoff) return false
    }
    if (q) {
      const haystack = `${repo.fullName} ${repo.description ?? ''} ${repo.owner} ${repo.name}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })
  if (sort.value === 'stargazers_count' || sort.value === 'forks_count') {
    const factor = direction.value === 'asc' ? 1 : -1
    filtered = [...filtered].sort((a, b) => {
      const av = sort.value === 'stargazers_count' ? a.starCount ?? 0 : a.forkCount ?? 0
      const bv = sort.value === 'stargazers_count' ? b.starCount ?? 0 : b.forkCount ?? 0
      return (av - bv) * factor
    })
  }
  return filtered
}

const displayRepos = computed(() => applyClientFilters(list.items.value))

const activeOrg = computed(() => org.value.trim())

function setOrg(login: string) {
  org.value = login
  if (favoritesOnly.value) favoritesOnly.value = false
}

function onOrgAvatarError(option: OrgOption) {
  option.avatarUrl = undefined
}

const favoriteRepos = computed(() => {
  const accountId = accountStore.currentAccountId
  if (!accountId) return []
  const orgFilter = activeOrg.value
  let entries = library.favoritesFor(accountId)
  if (favoriteGroup.value !== '__all__') {
    entries = entries.filter((e) => (e.group || '') === (favoriteGroup.value === '__empty__' ? '' : favoriteGroup.value))
  }
  const q = keyword.value.trim().toLowerCase()
  const cutoff = updatedWithin.value === 'any' ? 0 : Date.now() - Number(updatedWithin.value) * 24 * 3600 * 1000
  const lang = languageFilter.value.trim().toLowerCase()
  const repos = entries
    .map((entry) => {
      const snapshot = entry.repo
      if (snapshot) return snapshot
      const [owner = '', name = ''] = entry.repoFullName.split('/')
      return {
        id: 0,
        owner,
        name,
        fullName: entry.repoFullName,
        htmlUrl: `https://gitee.com/${entry.repoFullName}`,
        cloneUrl: `https://gitee.com/${entry.repoFullName}.git`,
        defaultBranch: 'master',
        private: false,
        fork: false,
        archived: false,
      } as Repo
    })
    .filter((repo) => {
      if (orgFilter && repo.owner !== orgFilter && (repo.fullName.split('/')[0] ?? '') !== orgFilter) return false
      if (forkFilter.value === 'fork' && !repo.fork) return false
      if (forkFilter.value === 'source' && repo.fork) return false
      if (archivedFilter.value === 'archived' && !repo.archived) return false
      if (archivedFilter.value === 'active' && repo.archived) return false
      if (lang && (repo.language ?? '').toLowerCase() !== lang) return false
      if (cutoff) {
        const time = Date.parse(repo.pushedAt || repo.updatedAt || '')
        if (!Number.isFinite(time) || time < cutoff) return false
      }
      if (q && !`${repo.fullName} ${repo.description ?? ''}`.toLowerCase().includes(q)) return false
      return true
    })
  return repos
})

const favoriteGroupOptions = computed(() => {
  const groups = new Set(library.favoriteGroups)
  for (const fav of library.favorites) if (fav.group) groups.add(fav.group)
  return Array.from(groups).sort()
})

const showEmpty = computed(() => (favoritesOnly.value ? favoriteRepos.value.length === 0 : !list.loading.value && displayRepos.value.length === 0))
const emptyText = computed(() => {
  if (favoritesOnly.value) return library.favorites.length ? t('repo.emptyFiltered') : t('repo.favoriteEmpty')
  return list.error.value ? '' : keyword.value || hasClientFilter.value ? t('repo.emptyFiltered') : t('repo.empty')
})

const hasClientFilter = computed(
  () =>
    !!keyword.value.trim() ||
    forkFilter.value !== 'all' ||
    archivedFilter.value !== 'all' ||
    !!languageFilter.value.trim() ||
    updatedWithin.value !== 'any' ||
    !!org.value.trim(),
)

function repoRoute(repo: Repo): string {
  // 以 fullName 为准：企业仓库的 owner.login 可能与真实空间路径不同，用 owner/name 拼路由会 404
  const [fullOwner = '', fullRepo = ''] = (repo.fullName ?? '').split('/')
  const owner = fullOwner || repo.owner
  const name = fullRepo || repo.name
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
}

function openRepo(repo: Repo) {
  if (!repo.fullName && !repo.owner && !repo.name) return
  void router.push(repoRoute(repo))
}

async function onRepoCreated(repo: Repo) {
  if (accountStore.currentAccountId) {
    await Promise.all([
      invalidateCache(accountStore.currentAccountId, { resource: 'repos' }),
      invalidateCache(accountStore.currentAccountId, { resource: 'repo-count' }),
    ])
  }
  ui.success(t('repo.createSuccess'))
  openRepo(repo)
}

async function refresh() {
  if (favoritesOnly.value) {
    await library.reload()
    return
  }
  await list.refresh()
}

function resetFilters() {
  const defaults = defaultRepoFilters()
  keywordInput.value = ''
  keyword.value = defaults.keyword
  visibility.value = defaults.visibility
  affiliation.value = defaults.affiliation
  org.value = defaults.org
  sort.value = defaults.sort
  direction.value = defaults.direction
  forkFilter.value = defaults.forkFilter
  archivedFilter.value = defaults.archivedFilter
  languageFilter.value = defaults.languageFilter
  updatedWithin.value = defaults.updatedWithin
  favoritesOnly.value = defaults.favoritesOnly
  favoriteGroup.value = defaults.favoriteGroup
}

let keywordTimer: ReturnType<typeof setTimeout> | undefined
watch(keywordInput, (value) => {
  if (keywordTimer) clearTimeout(keywordTimer)
  keywordTimer = setTimeout(() => {
    keyword.value = value
  }, 300)
})
watch(keyword, (value) => {
  if (keywordInput.value !== value) keywordInput.value = value
})

watch(
  () => accountStore.currentAccountId,
  (id, old) => {
    if (id === old) return
    void loadOrgs()
  },
)

async function loadOrgs() {
  if (!accountStore.currentAccountId) return
  try {
    orgs.value = await fetchUserOrgs(accountStore.currentAccountId)
  } catch {
    orgs.value = []
  }
}

function loadMore() {
  if (!favoritesOnly.value) void list.loadMore()
}

/* 移动端下拉刷新 */
function findScroller(el: EventTarget | null): HTMLElement | null {
  if (!(el instanceof HTMLElement)) return null
  return el.closest('.gm-content') as HTMLElement | null
}

function onTouchStart(event: TouchEvent) {
  const scroller = findScroller(event.currentTarget)
  if (!scroller || scroller.scrollTop > 0 || event.touches.length !== 1) {
    pulling.value = false
    return
  }
  touchStartY = event.touches[0].clientY
  touchStartScrollTop = scroller.scrollTop
  pulling.value = true
  pullDistance.value = 0
}

function onTouchMove(event: TouchEvent) {
  if (!pulling.value || event.touches.length !== 1) return
  const delta = event.touches[0].clientY - touchStartY
  if (delta > 0 && touchStartScrollTop <= 0) {
    pullDistance.value = Math.min(96, delta * 0.5)
    if (pullDistance.value > 8) event.preventDefault()
  } else {
    pullDistance.value = 0
  }
}

function onTouchEnd() {
  if (!pulling.value) return
  const shouldRefresh = pullDistance.value >= 48
  pulling.value = false
  pullDistance.value = 0
  if (shouldRefresh) void refresh()
}

onMounted(async () => {
  await library.init()
  const defaultSort = accountStore.currentAccount?.defaultRepoSort
  if (defaultSort) sort.value = defaultSort
  await loadOrgs()
})
</script>

<template>
  <div class="gm-page" @touchstart.passive="onTouchStart" @touchmove="onTouchMove" @touchend.passive="onTouchEnd">
    <div v-if="pullDistance > 0" class="gm-small gm-muted" style="text-align: center; height: 0; overflow: visible; transform: translateY(-8px)">
      {{ pullDistance >= 48 ? t('common.refreshNow') : t('repo.pullRefreshHint') }}
    </div>
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('repo.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('repo.subtitle') }}<template v-if="accountStore.currentAccount"> · {{ accountStore.currentAccount.note || accountStore.currentAccount.login }}</template></p>
      </div>
      <div class="gm-page-actions">
        <el-button type="primary" @click="createOpen = true"><el-icon><Plus /></el-icon><span>{{ t('repo.create') }}</span></el-button>
        <el-button :loading="list.refreshing.value" @click="refresh"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
        <el-button @click="showFilters = !showFilters">{{ showFilters ? t('common.collapse') : t('repo.filters') }}</el-button>
      </div>
    </div>

    <div v-if="orgs.length" class="gm-org-switch" role="group" :aria-label="t('repo.orgQuickFilter')">
      <span class="gm-org-switch-label">{{ t('repo.org') }}</span>
      <div class="gm-segmented">
        <button type="button" :class="{ active: !activeOrg }" :aria-pressed="!activeOrg" @click="setOrg('')">{{ t('repo.all') }}</button>
        <button
          v-for="o in orgs"
          :key="o.login"
          type="button"
          :class="{ active: activeOrg === o.login }"
          :aria-pressed="activeOrg === o.login"
          :title="o.name && o.name !== o.login ? `${o.name} (${o.login})` : o.login"
          @click="setOrg(o.login)"
        >
          <img v-if="o.avatarUrl" :src="o.avatarUrl" alt="" class="gm-org-avatar" loading="lazy" referrerpolicy="no-referrer" @error="onOrgAvatarError(o)" />
          <span>{{ o.name || o.login }}</span>
        </button>
      </div>
    </div>

    <div class="gm-card">
      <div class="gm-toolbar">
        <el-input v-model="keywordInput" :placeholder="t('repo.searchPlaceholder')" clearable style="max-width: 360px; flex: 1; min-width: 200px">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="sort" style="width: 150px">
          <el-option :label="`${t('repo.sort')}：${t('repo.sortUpdated')}`" value="updated" />
          <el-option :label="`${t('repo.sort')}：${t('repo.sortCreated')}`" value="created" />
          <el-option :label="`${t('repo.sort')}：${t('repo.sortPushed')}`" value="pushed" />
          <el-option :label="`${t('repo.sort')}：${t('repo.sortName')}`" value="full_name" />
          <el-option :label="`${t('repo.sort')}：${t('repo.sortStars')}`" value="stargazers_count" />
          <el-option :label="`${t('repo.sort')}：${t('repo.sortForks')}`" value="forks_count" />
        </el-select>
        <el-select v-model="direction" style="width: 104px">
          <el-option :label="t('repo.desc')" value="desc" />
          <el-option :label="t('repo.asc')" value="asc" />
        </el-select>
        <el-checkbox v-model="favoritesOnly">{{ t('repo.favoritesOnly') }}</el-checkbox>
        <el-select v-if="favoritesOnly" v-model="favoriteGroup" style="width: 160px">
          <el-option :label="t('repo.favoriteGroupAll')" value="__all__" />
          <el-option :label="t('repo.defaultGroup')" value="__empty__" />
          <el-option v-for="g in favoriteGroupOptions" :key="g" :label="g" :value="g" />
        </el-select>
        <span class="gm-toolbar-spacer" />
        <el-button v-if="hasClientFilter || favoritesOnly" text size="small" @click="resetFilters">{{ t('repo.resetFilters') }}</el-button>
      </div>

      <div v-show="showFilters" class="gm-filters" style="margin-top: 12px">
        <div class="gm-filter-item">
          <label>{{ t('repo.visibility') }}</label>
          <el-select v-model="visibility">
            <el-option :label="t('repo.all')" value="all" />
            <el-option :label="t('repo.public')" value="public" />
            <el-option :label="t('repo.private')" value="private" />
          </el-select>
        </div>
        <div class="gm-filter-item">
          <label>{{ t('repo.affiliation') }}</label>
          <el-select v-model="affiliation" clearable>
            <el-option :label="t('repo.all')" value="" />
            <el-option :label="t('repo.affiliationOwner')" value="owner" />
            <el-option :label="t('repo.affiliationCollaborator')" value="collaborator" />
            <el-option :label="t('repo.affiliationOrganization')" value="organization_member" />
          </el-select>
        </div>
        <div class="gm-filter-item">
          <label>{{ t('repo.org') }}</label>
          <el-select v-model="org" filterable allow-create clearable :placeholder="t('repo.orgPlaceholder')">
            <el-option v-for="o in orgOptions" :key="o" :label="o" :value="o" />
          </el-select>
        </div>
        <div class="gm-filter-item">
          <label>{{ t('repo.fork') }}</label>
          <el-select v-model="forkFilter">
            <el-option :label="t('common.all')" value="all" />
            <el-option :label="t('repo.forked')" value="fork" />
            <el-option :label="t('repo.sortName')" value="source" />
          </el-select>
        </div>
        <div class="gm-filter-item">
          <label>{{ t('repo.archived') }}</label>
          <el-select v-model="archivedFilter">
            <el-option :label="t('common.all')" value="all" />
            <el-option :label="t('repo.archived')" value="archived" />
            <el-option :label="t('common.enabled')" value="active" />
          </el-select>
        </div>
        <div class="gm-filter-item">
          <label>{{ t('repo.language') }}</label>
          <el-input v-model="languageFilter" :placeholder="t('repo.languagePlaceholder')" clearable />
        </div>
        <div class="gm-filter-item">
          <label>{{ t('repo.updatedWithin') }}</label>
          <el-select v-model="updatedWithin">
            <el-option :label="t('repo.updatedAny')" value="any" />
            <el-option :label="t('repo.updatedDay')" value="1" />
            <el-option :label="t('repo.updatedWeek')" value="7" />
            <el-option :label="t('repo.updatedMonth')" value="30" />
          </el-select>
        </div>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('repo.filterClientHint') }}</div>
    </div>

    <div v-if="!favoritesOnly && list.stale.value && list.error.value" class="gm-alert-banner" role="status">
      <el-icon><Warning /></el-icon>
      {{ t('common.staleCache') }}<span v-if="list.cachedAt.value"> · {{ t('common.cachedAt', { time: formatDateTime(list.cachedAt.value, settingsStore.locale) }) }}</span>
      <el-button text size="small" @click="refresh">{{ t('common.retry') }}</el-button>
    </div>
    <div v-else-if="!favoritesOnly && list.fromCache.value && !list.loading.value" class="gm-small gm-tertiary">
      {{ t('common.fromCache') }}<template v-if="list.cachedAt.value"> · {{ t('common.cachedAt', { time: formatDateTime(list.cachedAt.value, settingsStore.locale) }) }}</template>
    </div>

    <template v-if="favoritesOnly">
      <StateBlock :empty="showEmpty" :empty-text="emptyText" :empty-hint="!library.favorites.length ? t('repo.favoriteEmptyHint') : ''">
        <div class="gm-repo-grid">
          <RepoCard v-for="repo in favoriteRepos" :key="repo.fullName" :repo="repo" @open="openRepo" />
        </div>
      </StateBlock>
    </template>
    <template v-else>
      <StateBlock
        :loading="list.loading.value"
        :error="!displayRepos.length ? list.error.value : ''"
        :error-code="!displayRepos.length ? list.errorCode.value : ''"
        :empty="showEmpty"
        :empty-text="emptyText"
        :empty-hint="!hasClientFilter ? t('repo.emptyHint') : t('repo.emptyFilteredHint')"
        @retry="refresh"
      >
        <template #empty>
          <el-button v-if="hasClientFilter" size="small" @click="resetFilters">{{ t('repo.resetFilters') }}</el-button>
        </template>
        <div class="gm-small gm-tertiary gm-mb-8">{{ t('repo.repoCount', { count: displayRepos.length }) }}</div>
        <div class="gm-repo-grid">
          <RepoCard v-for="repo in displayRepos" :key="repo.fullName" :repo="repo" @open="openRepo" />
        </div>
        <LoadMore :loading="list.loadingMore.value" :has-more="list.hasMore.value" @load="loadMore" />
      </StateBlock>
    </template>

    <CreateRepoDialog v-model="createOpen" :orgs="orgs" @created="onRepoCreated" />
  </div>
</template>

<style scoped>
.gm-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
}
.gm-org-switch {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.gm-org-switch-label {
  font-size: 12.5px;
  color: var(--gm-text-tertiary);
  white-space: nowrap;
}
.gm-org-switch .gm-segmented button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.gm-org-avatar {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
}
</style>
