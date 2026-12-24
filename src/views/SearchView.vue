<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Search, Refresh, Delete, Clock, Link, Document, FolderOpened, Tickets, Share, Finished } from '@element-plus/icons-vue'
import type { Commit, Issue, Label, Repo, SearchIssueResult, SearchRepoResult } from '@/shared/types'
import { formatDateTime, formatRelative, shortSha } from '@/shared/format'
import { toGiteeApiError, type GiteeApiError } from '@/shared/errors'
import { db, ensureDbReady } from '@/storage/db'
import { fetchCommits, searchIssues, searchRepos } from '@/api/gitee'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { usePagedList } from '@/composables/usePagedList'
import RepoPicker from '@/components/common/RepoPicker.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import FilterToggle from '@/components/common/FilterToggle.vue'
import { openExternalUrl } from '@/platform/files'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const ui = useUiStore()
const logStore = useLogStore()

type SearchTab = 'all' | 'repos' | 'issues' | 'commits' | 'code' | 'history'
const tabs: Array<{ key: SearchTab; labelKey: string }> = [
  { key: 'all', labelKey: 'search.allResults' },
  { key: 'repos', labelKey: 'search.scopeRepos' },
  { key: 'issues', labelKey: 'search.scopeIssues' },
  { key: 'commits', labelKey: 'search.scopeCommits' },
  { key: 'code', labelKey: 'search.scopeCode' },
  { key: 'history', labelKey: 'search.scopeHistory' },
]
const activeTab = ref<SearchTab>('all')
const keyword = ref(String(route.query.q ?? ''))
const filters = reactive({ repo: '', author: '', label: '', state: '', language: '' })
/** 作用域筛选默认收起，仅保留搜索框、结果范围标签与筛选按钮 */
const showFilters = ref(false)
const hasScopeFilters = computed(() => ['commits', 'issues', 'all', 'repos'].includes(activeTab.value))
const activeFilterCount = computed(() => {
  let n = 0
  if (filters.repo.trim()) n++
  if (filters.author.trim()) n++
  if (filters.label.trim()) n++
  if (filters.state.trim()) n++
  if (filters.language.trim()) n++
  return n
})
watch(activeTab, () => {
  showFilters.value = false
})

const KNOWN_KEYS = ['repo', 'author', 'label', 'state', 'type', 'language']
interface ParsedKeyword {
  clean: string
  tokens: Record<string, string>
  recognized: Array<{ key: string; value: string }>
}

const parsed = computed<ParsedKeyword>(() => {
  const tokens: Record<string, string> = {}
  const recognized: Array<{ key: string; value: string }> = []
  const cleanParts: string[] = []
  for (const part of keyword.value.trim().split(/\s+/).filter(Boolean)) {
    const m = part.match(/^([a-zA-Z_]+):(.+)$/)
    if (m && KNOWN_KEYS.includes(m[1].toLowerCase())) {
      const key = m[1].toLowerCase()
      let value = m[2]
      if (key === 'type') value = value.toLowerCase() === 'pr' || value.toLowerCase() === 'pull_request' ? 'pr' : value.toLowerCase() === 'issue' ? 'issue' : value
      tokens[key] = value
      recognized.push({ key, value })
    } else {
      cleanParts.push(part)
    }
  }
  return { clean: cleanParts.join(' '), tokens, recognized }
})

const effectiveRepo = computed(() => (parsed.value.tokens.repo || filters.repo).trim())
const effectiveAuthor = computed(() => (parsed.value.tokens.author || filters.author).trim())
const effectiveLabel = computed(() => (parsed.value.tokens.label || filters.label).trim())
const effectiveState = computed(() => (parsed.value.tokens.state || filters.state).trim())
const effectiveLanguage = computed(() => (parsed.value.tokens.language || filters.language).trim())
const typeToken = computed(() => parsed.value.tokens.type ?? '')

/* ---------------- 状态 ---------------- */
const searching = ref(false)
const searchError = ref('')
const searchErrorCode = ref('')
const searched = ref(false)
const lastQuery = ref('')

const repoResults = ref<SearchRepoResult[]>([])
const repoTotal = ref<number | undefined>(undefined)
const issueResults = ref<SearchIssueResult[]>([])
const issueTotal = ref<number | undefined>(undefined)
const commitResults = ref<Commit[]>([])
const commitNote = ref('')

const repoPage = ref(1)
const repoHasMore = ref(false)
const issuePage = ref(1)
const issueHasMore = ref(false)

let requestSeq = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined

function setError(error: unknown) {
  const apiError = toGiteeApiError(error)
  searchError.value = apiError.message
  searchErrorCode.value = apiError.code
}

const currentPerPage = computed(() => (activeTab.value === 'all' ? 5 : settingsStore.pageSize))

/* ---------------- 搜索执行 ---------------- */
async function searchReposOnce(page: number, append = false) {
  const perPage = currentPerPage.value
  const q = parsed.value.clean || keyword.value.trim()
  const result = await searchRepos(accountStore.currentAccountId || null, {
    q,
    page,
    perPage,
    language: effectiveLanguage.value || undefined,
  })
  repoResults.value = append ? [...repoResults.value, ...result.items] : result.items
  repoTotal.value = result.total
  repoHasMore.value = result.hasMore
  repoPage.value = page
}

async function searchIssuesOnce(page: number, append = false) {
  const perPage = currentPerPage.value
  const q = parsed.value.clean || keyword.value.trim()
  const result = await searchIssues(accountStore.currentAccountId || null, {
    q,
    page,
    perPage,
    repo: effectiveRepo.value || undefined,
    author: effectiveAuthor.value || undefined,
    label: effectiveLabel.value || undefined,
    state: effectiveState.value || undefined,
  })
  let items = result.items
  if (typeToken.value === 'pr') items = items.filter((i) => i.isPullRequest)
  else if (typeToken.value === 'issue') items = items.filter((i) => !i.isPullRequest)
  issueResults.value = append ? [...issueResults.value, ...items] : items
  issueTotal.value = result.total
  issueHasMore.value = result.hasMore
  issuePage.value = page
}

async function searchCommitsOnce() {
  const accountId = accountStore.currentAccountId
  commitResults.value = []
  commitNote.value = ''
  if (!accountId || !effectiveRepo.value) return
  const [owner, repo] = effectiveRepo.value.split('/')
  if (!owner || !repo) return
  const kw = (parsed.value.clean || keyword.value).trim().toLowerCase()
  const collected: Commit[] = []
  for (let page = 1; page <= 3; page++) {
    const result = await fetchCommits(accountId, owner, repo, {
      author: effectiveAuthor.value || undefined,
      page,
      perPage: 50,
    })
    collected.push(...result.items)
    if (!result.hasMore) break
  }
  const filtered = collected.filter((commit) => {
    if (!kw) return true
    return `${commit.message} ${commit.authorName} ${commit.sha}`.toLowerCase().includes(kw)
  })
  commitResults.value = filtered
  commitNote.value = t('search.commitSearchResultNote')
}

function validateBeforeSearch(): boolean {
  searchError.value = ''
  searchErrorCode.value = ''
  const kw = keyword.value.trim()
  if (activeTab.value === 'history') return false
  if (!kw) {
    searchError.value = t('search.keywordRequired')
    return false
  }
  if (kw.length > 100) {
    searchError.value = t('search.inputTooLong')
    return false
  }
  return true
}

async function runSearch() {
  if (activeTab.value === 'code' || activeTab.value === 'history') return
  if (!validateBeforeSearch()) return
  const seq = ++requestSeq
  searching.value = true
  searched.value = true
  lastQuery.value = keyword.value.trim()
  try {
    if (activeTab.value === 'all') {
      const tasks: Promise<unknown>[] = []
      if (keyword.value.trim()) {
        tasks.push(searchReposOnce(1, false))
        tasks.push(searchIssuesOnce(1, false))
      }
      const results = await Promise.allSettled(tasks)
      if (seq !== requestSeq) return
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
      if (rejected) setError(rejected.reason)
      if (rejected && !repoResults.value.length && !issueResults.value.length) {
        searching.value = false
        return
      }
    } else if (activeTab.value === 'repos') {
      await searchReposOnce(1, false)
    } else if (activeTab.value === 'issues') {
      await searchIssuesOnce(1, false)
    } else if (activeTab.value === 'commits') {
      if (!effectiveRepo.value) {
        searchError.value = t('search.commitSearchNeedRepo')
        searching.value = false
        searched.value = false
        return
      }
      await searchCommitsOnce()
    }
    if (seq === requestSeq) {
      await saveHistory(keyword.value.trim(), activeTab.value)
      await logStore.logOperation({
        module: 'search',
        action: 'search.run',
        result: 'success',
        message: `搜索（${activeTab.value}）：${keyword.value.trim().slice(0, 80)}`,
        accountId: accountStore.currentAccountId || undefined,
      })
    }
  } catch (error) {
    if (seq === requestSeq) setError(error)
  } finally {
    if (seq === requestSeq) searching.value = false
  }
}

async function loadMoreRepos() {
  if (searching.value || !repoHasMore.value) return
  searching.value = true
  try {
    await searchReposOnce(repoPage.value + 1, true)
  } catch (error) {
    setError(error)
  } finally {
    searching.value = false
  }
}

async function loadMoreIssues() {
  if (searching.value || !issueHasMore.value) return
  searching.value = true
  try {
    await searchIssuesOnce(issuePage.value + 1, true)
  } catch (error) {
    setError(error)
  } finally {
    searching.value = false
  }
}

function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer)
  if (!keyword.value.trim()) {
    searched.value = false
    return
  }
  if (activeTab.value === 'code' || activeTab.value === 'history') return
  searchTimer = setTimeout(() => {
    void runSearch()
  }, 300)
}

function switchTab(tab: SearchTab) {
  activeTab.value = tab
  if (tab === 'history') {
    void loadHistory()
    return
  }
  if (tab === 'code') return
  if (keyword.value.trim()) void runSearch()
}

function submitSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  void runSearch()
}

function clearKeyword() {
  keyword.value = ''
  searched.value = false
  searchError.value = ''
  repoResults.value = []
  issueResults.value = []
  commitResults.value = []
  commitNote.value = ''
  lastQuery.value = ''
}

/* ---------------- 搜索建议 ---------------- */
async function fetchSuggestions(query: string, cb: (items: Array<{ value: string }>) => void) {
  const q = (query || '').trim().toLowerCase()
  const values = new Set<string>()
  try {
    for (const item of history.value) {
      if (item.keyword.toLowerCase().includes(q)) values.add(item.keyword)
    }
  } catch {
    // ignore
  }
  const accountId = accountStore.currentAccountId
  if (accountId) {
    for (const fav of library.favoritesFor(accountId)) {
      if (fav.repoFullName.toLowerCase().includes(q)) values.add(`repo:${fav.repoFullName}`)
    }
    for (const recent of library.recentFor(accountId).slice(0, 10)) {
      if (recent.repoFullName.toLowerCase().includes(q)) values.add(`repo:${recent.repoFullName}`)
    }
  }
  cb(Array.from(values).slice(0, 10).map((value) => ({ value })))
}

function onSuggestionSelect(item: Record<string, unknown>) {
  keyword.value = String(item.value ?? '')
  submitSearch()
}

/* ---------------- 搜索历史 ---------------- */
interface HistoryRow {
  id: number
  accountId: string
  keyword: string
  scope: string
  createdAt: string
}
const history = ref<HistoryRow[]>([])

function historyAccountId(): string {
  return accountStore.currentAccountId || '__local__'
}

async function loadHistory() {
  await ensureDbReady()
  const rows = await db.searchHistory.where('accountId').equals(historyAccountId()).toArray()
  rows.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))
  history.value = rows.slice(0, 80) as HistoryRow[]
}

async function saveHistory(keywordValue: string, scope: string) {
  if (!keywordValue) return
  try {
    await ensureDbReady()
    const accountId = historyAccountId()
    const existing = await db.searchHistory.where('accountId').equals(accountId).toArray()
    const duplicates = existing.filter((h) => h.keyword === keywordValue && h.scope === scope)
    if (duplicates.length) await db.searchHistory.bulkDelete(duplicates.map((d) => d.id).filter((id): id is number => id !== undefined))
    await db.searchHistory.add({ accountId, keyword: keywordValue, scope, createdAt: new Date().toISOString() })
    const rows = await db.searchHistory.where('accountId').equals(accountId).toArray()
    if (rows.length > 80) {
      rows.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))
      await db.searchHistory.bulkDelete(rows.slice(80).map((r) => r.id).filter((id): id is number => id !== undefined))
    }
    await loadHistory()
  } catch {
    // 历史记录失败不影响搜索
  }
}

async function removeHistory(row: HistoryRow) {
  await db.searchHistory.delete(row.id)
  await loadHistory()
}

async function clearHistory() {
  try {
    await ElMessageBox.confirm(t('search.clearHistoryConfirm'), t('search.clearHistory'), {
      type: 'warning',
      confirmButtonText: t('common.clear'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  await db.searchHistory.where('accountId').equals(historyAccountId()).delete()
  await loadHistory()
  ui.success(t('common.success'))
}

function applyHistory(row: HistoryRow) {
  keyword.value = row.keyword
  if (['all', 'repos', 'issues', 'commits', 'code'].includes(row.scope)) activeTab.value = row.scope as SearchTab
  void runSearch()
}

/* ---------------- 本地结果 ---------------- */
const localRepos = computed(() => {
  const accountId = accountStore.currentAccountId
  if (!accountId) return []
  const q = (parsed.value.clean || keyword.value).trim().toLowerCase()
  const seen = new Set<string>()
  const out: Array<{ fullName: string; description?: string; repo?: Repo; source: 'favorite' | 'recent' }> = []
  for (const fav of library.favoritesFor(accountId)) {
    if (seen.has(fav.repoFullName)) continue
    const repo = fav.repo
    if (!q || `${fav.repoFullName} ${repo?.description ?? ''}`.toLowerCase().includes(q)) {
      seen.add(fav.repoFullName)
      out.push({ fullName: fav.repoFullName, description: repo?.description, repo, source: 'favorite' })
    }
  }
  for (const recent of library.recentFor(accountId)) {
    if (seen.has(recent.repoFullName)) continue
    const repo = recent.repo
    if (!q || `${recent.repoFullName} ${repo?.description ?? ''}`.toLowerCase().includes(q)) {
      seen.add(recent.repoFullName)
      out.push({ fullName: recent.repoFullName, description: repo?.description, repo, source: 'recent' })
    }
  }
  return out.slice(0, 8)
})

/* ---------------- 结果跳转 ---------------- */
function openRepo(fullName: string) {
  void router.push(`/repos/${fullName}`)
}

function openIssueResult(item: SearchIssueResult) {
  if (item.repoFullName) {
    void router.push({ path: `/repos/${item.repoFullName}`, query: item.isPullRequest ? { tab: 'pulls', number: String(item.number) } : { tab: 'issues', number: String(item.number) } })
  } else if (item.htmlUrl) {
    void openExternalUrl(item.htmlUrl)
  }
}

function openCommit(commit: Commit) {
  if (!effectiveRepo.value) return
  void router.push({ path: `/repos/${effectiveRepo.value}`, query: { tab: 'commits', sha: commit.sha } })
}

function openCodeSearch() {
  const q = keyword.value.trim()
  const url = q ? `https://search.gitee.com/?q=${encodeURIComponent(q)}&type=code` : 'https://search.gitee.com/'
  void openExternalUrl(url)
}

function issueStateLabel(state: string): string {
  if (state === 'open') return t('search.stateOpen')
  if (state === 'closed') return t('search.stateClosed')
  if (state === 'merged') return t('search.stateMerged')
  return state
}

function showErrorBanner(): boolean {
  return !!searchError.value && searched.value
}

/* 路由初始参数 */
if (route.query.q) keyword.value = String(route.query.q)
if (route.query.tab && ['all', 'repos', 'issues', 'commits', 'code', 'history'].includes(String(route.query.tab))) activeTab.value = String(route.query.tab) as SearchTab

watch(
  () => accountStore.currentAccountId,
  () => {
    void loadHistory()
  },
)

onMounted(async () => {
  await library.init()
  await loadHistory()
  if (keyword.value.trim() && activeTab.value !== 'history' && activeTab.value !== 'code') void runSearch()
})

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('search.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('search.subtitle') }}</p>
      </div>
    </div>

    <div class="gm-card">
      <div class="gm-flex-wrap gm-flex" style="gap: 8px">
        <div class="gm-grow" style="min-width: 240px">
          <el-autocomplete
            v-model="keyword"
            :fetch-suggestions="fetchSuggestions"
            :placeholder="t('search.placeholder')"
            clearable
            style="width: 100%"
            :trigger-on-focus="false"
            @input="onSearchInput"
            @keyup.enter="submitSearch"
            @select="onSuggestionSelect"
          >
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-autocomplete>
        </div>
        <el-button type="primary" :loading="searching" @click="submitSearch"><el-icon><Search /></el-icon><span>{{ t('search.searchBtn') }}</span></el-button>
        <el-button v-if="keyword" @click="clearKeyword">{{ t('search.clearSearch') }}</el-button>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('search.debounceHint') }} · {{ t('search.syntaxTip') }} · {{ t('search.maxLengthHint') }}</div>
      <div v-if="parsed.recognized.length" class="gm-flex-wrap gm-flex gm-mt-8" style="gap: 4px">
        <span class="gm-small gm-muted">{{ t('search.parseTokens') }}：</span>
        <span v-for="tok in parsed.recognized" :key="tok.key + tok.value" class="gm-chip primary gm-mono">{{ tok.key }}:{{ tok.value }}</span>
      </div>

      <div class="gm-flex-wrap gm-flex gm-mt-12" style="align-items: center; gap: 8px">
        <div class="gm-segmented" role="tablist">
          <button v-for="tab in tabs" :key="tab.key" :class="{ active: activeTab === tab.key }" role="tab" :aria-selected="activeTab === tab.key" @click="switchTab(tab.key)">{{ t(tab.labelKey) }}</button>
        </div>
        <span class="gm-toolbar-spacer" />
        <FilterToggle v-if="hasScopeFilters" :expanded="showFilters" :count="activeFilterCount" @toggle="showFilters = !showFilters" />
      </div>

      <!-- 作用域筛选 -->
      <div v-if="hasScopeFilters" v-show="showFilters" class="gm-filters" style="margin-top: 12px">
        <div v-if="activeTab === 'commits' || activeTab === 'issues' || activeTab === 'all'" class="gm-filter-item wide">
          <label>{{ t('search.repoFilter') }}</label>
          <RepoPicker v-model="filters.repo" :placeholder="t('search.repoFilterPlaceholder')" />
        </div>
        <div v-if="activeTab === 'commits'" class="gm-filter-item">
          <label>{{ t('search.authorFilter') }}</label>
          <el-input v-model="filters.author" :placeholder="t('search.filterAuthorPlaceholder')" clearable />
        </div>
        <template v-if="activeTab === 'issues' || activeTab === 'all'">
          <div class="gm-filter-item">
            <label>{{ t('search.authorFilter') }}</label>
            <el-input v-model="filters.author" :placeholder="t('search.filterAuthorPlaceholder')" clearable />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('search.labelFilter') }}</label>
            <el-input v-model="filters.label" :placeholder="t('search.filterLabelPlaceholder')" clearable />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('search.stateFilter') }}</label>
            <el-select v-model="filters.state" clearable>
              <el-option :label="t('search.stateOpen')" value="open" />
              <el-option :label="t('search.stateClosed')" value="closed" />
              <el-option :label="t('search.stateMerged')" value="merged" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('search.languageFilter') }}</label>
            <el-input v-model="filters.language" :placeholder="t('search.filterLanguagePlaceholder')" clearable />
          </div>
        </template>
        <div v-if="activeTab === 'repos' || activeTab === 'all'" class="gm-filter-item">
          <label>{{ t('search.languageFilter') }}</label>
          <el-input v-model="filters.language" :placeholder="t('search.filterLanguagePlaceholder')" clearable />
        </div>
      </div>
      <div v-if="activeTab === 'repos' || activeTab === 'issues' || activeTab === 'all'" class="gm-small gm-tertiary gm-mt-8">{{ t('search.publicSearchHint') }}</div>
    </div>

    <!-- 错误 -->
    <div v-if="showErrorBanner()" class="gm-alert-banner danger" role="alert">
      <span class="gm-grow">{{ searchErrorCode ? `${t(`error.${searchErrorCode}`)}` : '' }} {{ searchError }}</span>
      <el-button size="small" @click="submitSearch">{{ t('common.retry') }}</el-button>
    </div>

    <!-- 代码搜索 -->
    <div v-if="activeTab === 'code'" class="gm-card">
      <div class="gm-empty">
        <el-icon class="gm-empty-icon"><Document /></el-icon>
        <h3 style="margin: 0 0 6px; color: var(--gm-text)">{{ t('search.codeUnsupportedTitle') }}</h3>
        <p style="max-width: 520px; margin: 0 auto 12px">{{ t('search.codeUnsupportedDesc') }}</p>
        <el-button type="primary" @click="openCodeSearch"><el-icon><Link /></el-icon><span>{{ t('search.openWebSearch') }}</span></el-button>
      </div>
    </div>

    <!-- 搜索历史 -->
    <div v-else-if="activeTab === 'history'" class="gm-card">
      <div class="gm-card-title">
        <span><el-icon><Clock /></el-icon> {{ t('search.historyTitle') }}</span>
        <el-button size="small" type="danger" plain :disabled="!history.length" @click="clearHistory"><el-icon><Delete /></el-icon><span>{{ t('search.clearHistory') }}</span></el-button>
      </div>
      <div v-if="!history.length" class="gm-empty" style="padding: 18px">
        <p style="margin: 0 0 4px">{{ t('search.historyEmpty') }}</p>
        <div class="gm-small gm-tertiary">{{ t('search.historyEmptyHint') }}</div>
      </div>
      <div v-else class="gm-list" style="gap: 6px">
        <div v-for="row in history" :key="row.id" class="gm-list-row" style="padding: 8px 10px; align-items: center">
          <button class="gm-link-btn gm-grow" style="text-align: left; word-break: break-word" @click="applyHistory(row)">
            {{ row.keyword }}
            <span class="gm-chip" style="margin-left: 6px">{{ row.scope }}</span>
          </button>
          <span class="gm-small gm-tertiary">{{ formatRelative(row.createdAt, settingsStore.locale) }}</span>
          <el-button size="small" text type="danger" :aria-label="t('search.removeHistory')" @click="removeHistory(row)"><el-icon><Delete /></el-icon></el-button>
        </div>
      </div>
    </div>

    <!-- 搜索结果 -->
    <template v-else>
      <StateBlock v-if="searching && !searched" :loading="true" />
      <div v-else-if="!searched" class="gm-card">
        <div class="gm-empty">
          <el-icon class="gm-empty-icon"><Search /></el-icon>
          <p style="margin: 0 0 4px">{{ t('search.searchableHint') }}</p>
          <div class="gm-small gm-tertiary">{{ t('search.syntaxHint') }}</div>
        </div>
      </div>
      <template v-else>
        <div class="gm-small gm-tertiary">
          <el-icon><Search /></el-icon> {{ t('search.resultsCount', { count: activeTab === 'commits' ? commitResults.length : activeTab === 'issues' ? (issueTotal ?? issueResults.length) : activeTab === 'repos' ? (repoTotal ?? repoResults.length) : ((repoTotal ?? repoResults.length) + (issueTotal ?? issueResults.length)) }) }}
          · {{ t('search.keywordRequired') }}：{{ lastQuery }}
        </div>

        <!-- 仓库结果 -->
        <div v-if="activeTab === 'all' || activeTab === 'repos'" class="gm-card">
          <div class="gm-card-title">
            <span><el-icon><FolderOpened /></el-icon> {{ t('search.resultRepo') }} <span class="gm-chip">{{ t('search.sourceServer') }}</span></span>
            <el-button v-if="activeTab === 'all'" text size="small" @click="switchTab('repos')">{{ t('dashboard.viewAll') }}</el-button>
          </div>
          <div v-if="searching && activeTab === 'repos' && !repoResults.length" class="gm-small gm-muted">{{ t('search.searching') }}</div>
          <div v-else-if="!repoResults.length" class="gm-small gm-muted">{{ t('search.noResultsHint') }}</div>
          <div v-else class="gm-list" style="gap: 6px">
            <div v-for="repo in repoResults" :key="repo.id" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openRepo(repo.fullName)">
              <div class="gm-grow" style="min-width: 0">
                <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                  <span style="font-weight: 600; color: var(--gm-primary); word-break: break-all">{{ repo.fullName }}</span>
                  <span v-if="repo.private" class="gm-chip warning">{{ t('repo.private') }}</span>
                  <span v-if="repo.fork" class="gm-chip info">{{ t('repo.forked') }}</span>
                  <span v-if="repo.language" class="gm-chip">{{ repo.language }}</span>
                </div>
                <div class="gm-small gm-muted gm-clamp-2 gm-mt-8">{{ repo.description || t('common.noData') }}</div>
              </div>
              <span class="gm-small gm-tertiary">{{ formatRelative(repo.updatedAt, settingsStore.locale) }}</span>
            </div>
          </div>
          <div v-if="repoHasMore && activeTab === 'repos'" style="text-align: center; margin-top: 8px">
            <el-button size="small" :loading="searching" @click="loadMoreRepos">{{ t('common.loadMore') }}</el-button>
          </div>
        </div>

        <!-- 本地仓库结果 -->
        <div v-if="(activeTab === 'all' || activeTab === 'repos') && localRepos.length" class="gm-card">
          <div class="gm-card-title">
            <span><el-icon><FolderOpened /></el-icon> {{ t('search.resultRepo') }} <span class="gm-chip">{{ t('search.sourceLocal') }}</span></span>
          </div>
          <div class="gm-small gm-tertiary gm-mb-8">{{ t('search.localFilterNote') }} · {{ t('search.suggestionsFromCache') }}</div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="item in localRepos" :key="item.fullName" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openRepo(item.fullName)">
              <div class="gm-grow" style="min-width: 0">
                <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                  <span style="font-weight: 600; word-break: break-all">{{ item.fullName }}</span>
                  <span class="gm-chip" :class="item.source === 'favorite' ? 'primary' : ''">{{ item.source === 'favorite' ? t('repo.favorite') : t('repo.recent') }}</span>
                </div>
                <div class="gm-small gm-muted gm-ellipsis gm-mt-8">{{ item.description || t('common.noData') }}</div>
              </div>
            </div>
          </div>
        </div>

        <!-- Issue / PR 结果 -->
        <div v-if="activeTab === 'all' || activeTab === 'issues'" class="gm-card">
          <div class="gm-card-title">
            <span><el-icon><Tickets /></el-icon> {{ t('search.issueAndPr') }} <span class="gm-chip">{{ t('search.sourceServer') }}</span></span>
            <el-button v-if="activeTab === 'all'" text size="small" @click="switchTab('issues')">{{ t('dashboard.viewAll') }}</el-button>
          </div>
          <div v-if="searching && activeTab === 'issues' && !issueResults.length" class="gm-small gm-muted">{{ t('search.searching') }}</div>
          <div v-else-if="!issueResults.length" class="gm-small gm-muted">{{ t('search.noResultsHint') }}</div>
          <div v-else class="gm-list" style="gap: 6px">
            <div v-for="item in issueResults" :key="item.id + '-' + item.repoFullName" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openIssueResult(item)">
              <span class="gm-chip" :class="item.isPullRequest ? 'success' : 'info'">{{ item.isPullRequest ? t('search.resultPull') : t('search.resultIssue') }}</span>
              <div class="gm-grow" style="min-width: 0">
                <div style="font-weight: 600; word-break: break-word">{{ item.title }}</div>
                <div class="gm-small gm-muted gm-mt-8">
                  <span>{{ item.repoFullName }}</span> · <span class="gm-mono">#{{ item.number }}</span>
                  <template v-if="item.author"> · {{ item.author.login }}</template>
                  <template v-if="item.updatedAt"> · {{ formatRelative(item.updatedAt, settingsStore.locale) }}</template>
                </div>
              </div>
              <span class="gm-chip">{{ issueStateLabel(item.state) }}</span>
            </div>
          </div>
          <div v-if="issueHasMore && activeTab === 'issues'" style="text-align: center; margin-top: 8px">
            <el-button size="small" :loading="searching" @click="loadMoreIssues">{{ t('common.loadMore') }}</el-button>
          </div>
        </div>

        <!-- 提交结果 -->
        <div v-if="activeTab === 'commits'" class="gm-card">
          <div class="gm-card-title">
            <span><el-icon><Share /></el-icon> {{ t('search.resultCommit') }} <span class="gm-chip">{{ t('search.sourceServer') }}</span></span>
          </div>
          <div class="gm-small gm-tertiary gm-mb-8">{{ t('search.commitSearchHint') }}<template v-if="commitNote"> · {{ commitNote }}</template></div>
          <div v-if="!effectiveRepo" class="gm-alert-banner">{{ t('search.commitSearchNeedRepo') }}</div>
          <div v-else-if="searching" class="gm-small gm-muted">{{ t('search.searching') }}</div>
          <div v-else-if="!commitResults.length" class="gm-small gm-muted">{{ t('search.commitSearchEmpty') }}</div>
          <div v-else class="gm-list" style="gap: 6px">
            <div v-for="commit in commitResults" :key="commit.sha" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openCommit(commit)">
              <div class="gm-grow" style="min-width: 0">
                <div style="font-weight: 500; word-break: break-word">{{ commit.message.split('\n')[0] }}</div>
                <div class="gm-small gm-muted gm-mt-8">{{ commit.authorName }} · {{ formatDateTime(commit.authoredAt, settingsStore.locale) }}</div>
              </div>
              <span class="gm-mono gm-chip">{{ shortSha(commit.sha) }}</span>
            </div>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>
