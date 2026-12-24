<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { FolderOpened, Refresh, Close } from '@element-plus/icons-vue'
import type { Repo } from '@/shared/types'
import { cachedFetch } from '@/storage/cache'
import { fetchRepo, fetchUserRepos } from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useRepoScopeStore } from '@/stores/repoScope'
import RepoPicker from '@/components/common/RepoPicker.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import RepoIssues from '@/components/repo/RepoIssues.vue'
import RepoPulls from '@/components/repo/RepoPulls.vue'
import RepoReleases from '@/components/repo/RepoReleases.vue'

const props = defineProps<{ kind: 'issues' | 'pulls' | 'releases' }>()
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const repoScope = useRepoScopeStore()

const rememberedRepo = computed(() => repoScope.selected(accountStore.currentAccountId))

const repoQuery = computed({
  // URL ?repo= 优先（分享链接、前进后退、直接改地址）；否则回退到跨模块共享的选择
  get: () => String(route.query.repo ?? '').trim() || rememberedRepo.value,
  set: (value: string) => {
    const fullName = String(value ?? '').trim()
    repoScope.select(accountStore.currentAccountId, fullName)
    const query: Record<string, string> = {}
    if (fullName) query.repo = fullName
    void router.replace({ path: route.path, query })
  },
})
const repoInfo = ref<Repo | null>(null)
const loading = ref(false)
const error = ref('')
const errorCode = ref('')

const titleKey = computed(() => (props.kind === 'issues' ? 'issue.title' : props.kind === 'pulls' ? 'pr.title' : 'release.title'))
const subtitleKey = computed(() => (props.kind === 'issues' ? 'issue.subtitle' : props.kind === 'pulls' ? 'pr.subtitle' : 'release.subtitle'))
const selectRepoLabelKey = computed(() => (props.kind === 'issues' ? 'issue.selectRepo' : props.kind === 'pulls' ? 'pr.selectRepo' : 'release.selectRepo'))
const selectRepoHintKey = computed(() => (props.kind === 'issues' ? 'issue.selectRepoHint' : props.kind === 'pulls' ? 'pr.selectRepoHint' : 'release.selectRepoHint'))
const selectRepoDescKey = computed(() => (props.kind === 'issues' ? 'issue.selectRepoDesc' : props.kind === 'pulls' ? 'pr.selectRepoDesc' : 'release.selectRepoDesc'))
const owner = computed(() => (repoQuery.value.split('/')[0] ?? '').trim())
const repoName = computed(() => (repoQuery.value.split('/')[1] ?? '').trim())

const canWrite = computed(() => {
  if (!repoInfo.value) return false
  if (repoInfo.value.permission) return repoInfo.value.permission.push
  return !!accountStore.currentAccount && repoInfo.value.owner.toLowerCase() === accountStore.currentAccount.login.toLowerCase()
})
const canAdmin = computed(() => {
  if (!repoInfo.value) return false
  if (repoInfo.value.permission) return repoInfo.value.permission.admin
  return !!accountStore.currentAccount && repoInfo.value.owner.toLowerCase() === accountStore.currentAccount.login.toLowerCase()
})

const suggestedRepos = ref<string[]>([])
const suggestedLoading = ref(false)
let suggestedLoadedFor = ''
let suggestedInFlight: string | null = null

const quickRepos = computed(() => {
  const accountId = accountStore.currentAccountId
  const set = new Set<string>()
  for (const fav of library.favoritesFor(accountId)) set.add(fav.repoFullName)
  for (const recent of library.recentFor(accountId)) set.add(recent.repoFullName)
  for (const name of suggestedRepos.value) set.add(name)
  set.delete(repoQuery.value)
  return Array.from(set).slice(0, 12)
})

async function loadSuggestedRepos() {
  const accountId = accountStore.currentAccountId
  if (!accountId) {
    suggestedRepos.value = []
    suggestedLoadedFor = ''
    return
  }
  // 同一账号已加载或正在加载时不重复请求
  if (suggestedLoadedFor === accountId || suggestedInFlight === accountId) return
  suggestedInFlight = accountId
  suggestedLoading.value = true
  try {
    const result = await fetchUserRepos(accountId, { page: 1, perPage: 12, sort: 'updated', direction: 'desc' })
    if (accountId === accountStore.currentAccountId) {
      suggestedRepos.value = result.items.map((r) => r.fullName)
      suggestedLoadedFor = accountId
    }
  } catch {
    if (accountId === accountStore.currentAccountId) suggestedRepos.value = []
  } finally {
    if (suggestedInFlight === accountId) suggestedInFlight = null
    if (accountId === accountStore.currentAccountId) suggestedLoading.value = false
  }
}

function ttlMs(): number {
  const minutes = accountStore.currentAccount?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

let loadSeq = 0

async function loadRepo(force = false) {
  const mySeq = ++loadSeq
  error.value = ''
  errorCode.value = ''
  if (!repoQuery.value || !owner.value || !repoName.value) {
    repoInfo.value = null
    loading.value = false
    return
  }
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  loading.value = true
  try {
    const result = await cachedFetch<Repo>({
      accountId,
      resource: 'repo',
      repoFullName: repoQuery.value,
      query: {},
      ttlMs: ttlMs(),
      force,
      allowStale: true,
      fetcher: () => fetchRepo(accountId, owner.value, repoName.value),
    })
    if (mySeq !== loadSeq) return
    repoInfo.value = result.data
  } catch (err) {
    if (mySeq !== loadSeq) return
    const apiError = toGiteeApiError(err)
    error.value = apiError.message
    errorCode.value = apiError.code
    repoInfo.value = null
  } finally {
    if (mySeq === loadSeq) loading.value = false
  }
}

function selectRepo(fullName: string) {
  if (fullName) repoQuery.value = fullName
}

function openDetail() {
  if (repoQuery.value) void router.push(`/repos/${repoQuery.value}`)
}

let lastAccountId = accountStore.currentAccountId

function syncSharedRepo() {
  const accountId = accountStore.currentAccountId
  const fromRoute = String(route.query.repo ?? '').trim()
  // 账号切换：URL 中上一账号的仓库不写入新账号记忆，改用新账号自己的共享选择
  if (accountId !== lastAccountId) {
    lastAccountId = accountId
    const remembered = accountId ? repoScope.selected(accountId) : ''
    if (fromRoute !== remembered) {
      const query: Record<string, string> = { ...(route.query as Record<string, string>) }
      if (remembered) query.repo = remembered
      else delete query.repo
      delete query.number
      void router.replace({ path: route.path, query })
    }
    return
  }
  if (fromRoute) {
    // 显式链接、前进后退或直接修改地址进入：同步为共享选择
    if (accountId && repoScope.selected(accountId) !== fromRoute) repoScope.select(accountId, fromRoute)
    return
  }
  // 模块切换后 URL 未携带仓库：从共享选择补回，保证 Issue / Pull Request / Release 使用同一仓库
  const remembered = accountId ? repoScope.selected(accountId) : ''
  if (remembered) {
    void router.replace({ path: route.path, query: { ...(route.query as Record<string, string>), repo: remembered } })
  }
}

watch(
  () => [route.query.repo, route.path, accountStore.currentAccountId] as const,
  () => syncSharedRepo(),
  { immediate: true },
)

watch(
  () => [repoQuery.value, accountStore.currentAccountId] as const,
  () => {
    void loadRepo(false)
  },
)

watch(
  () => accountStore.currentAccountId,
  () => {
    void loadSuggestedRepos()
  },
)

onMounted(async () => {
  await library.init()
  void loadRepo(false)
  void loadSuggestedRepos()
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t(titleKey) }}</h2>
        <p class="gm-page-subtitle">{{ t(subtitleKey) }}</p>
      </div>
      <div v-if="repoQuery" class="gm-page-actions">
        <el-button :loading="loading" @click="loadRepo(true)"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
        <el-button @click="openDetail">{{ t('repo.detail') }}</el-button>
      </div>
    </div>

    <div class="gm-card">
      <div class="gm-filters" style="align-items: flex-start">
        <div class="gm-filter-item wide">
          <label>{{ t(selectRepoLabelKey) }}</label>
          <div class="gm-flex">
            <RepoPicker v-model="repoQuery" :placeholder="t('issue.selectRepoPlaceholder')" />
            <el-button v-if="repoQuery" @click="repoQuery = ''"><el-icon><Close /></el-icon></el-button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="!repoQuery" class="gm-card">
      <div class="gm-empty">
        <el-icon class="gm-empty-icon"><FolderOpened /></el-icon>
        <p style="margin: 0 0 6px">{{ t(selectRepoHintKey) }}</p>
        <div class="gm-small gm-tertiary" style="max-width: 560px">{{ t(selectRepoDescKey) }}</div>
        <div v-if="quickRepos.length" class="gm-mt-12" style="max-width: 680px">
          <div class="gm-small gm-tertiary gm-mb-8">{{ t('issue.quickPickRepos') }}</div>
          <div class="gm-flex-wrap gm-flex" style="gap: 6px; justify-content: center">
            <button
              v-for="name in quickRepos"
              :key="name"
              type="button"
              class="gm-chip primary"
              style="cursor: pointer; border: 1px solid transparent; padding: 3px 10px"
              @click="selectRepo(name)"
            >
              {{ name }}
            </button>
          </div>
        </div>
        <div v-else-if="!suggestedLoading" class="gm-small gm-tertiary gm-mt-8">{{ t('issue.noReposHint') }}</div>
      </div>
    </div>
    <StateBlock v-else-if="loading && !repoInfo" :loading="true" :loading-text="t('common.loading')" />
    <StateBlock v-else-if="error && !repoInfo" :error="error" :error-code="errorCode" @retry="loadRepo(true)" />
    <template v-else-if="repoInfo">
      <RepoIssues v-if="kind === 'issues'" :owner="owner" :repo-name="repoName" :repo-info="repoInfo" :can-write="canWrite" />
      <RepoPulls v-else-if="kind === 'pulls'" :owner="owner" :repo-name="repoName" :repo-info="repoInfo" :can-write="canWrite" />
      <RepoReleases v-else :owner="owner" :repo-name="repoName" :repo-info="repoInfo" :can-write="canWrite" />
    </template>
  </div>
</template>
