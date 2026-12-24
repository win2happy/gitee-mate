<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, Refresh, Link, Download, CopyDocument, Document, Files, Search } from '@element-plus/icons-vue'
import type { Branch, Commit, Repo, Tag } from '@/shared/types'
import { formatDateTime, formatRelative, shortSha } from '@/shared/format'
import { cachedFetch } from '@/storage/cache'
import { fetchBranches, fetchCommits, fetchCommit, fetchTags } from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { usePagedList } from '@/composables/usePagedList'
import { openExternalUrl } from '@/platform/files'
import DiffView from '@/components/common/DiffView.vue'
import CopyText from '@/components/common/CopyText.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import LoadMore from '@/components/common/LoadMore.vue'
import FilterToggle from '@/components/common/FilterToggle.vue'

const props = defineProps<{
  owner: string
  repoName: string
  repoInfo: Repo
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()

const fullName = computed(() => `${props.owner}/${props.repoName}`)
const accountId = computed(() => accountStore.currentAccountId)

const branches = ref<Branch[]>([])
const tags = ref<Tag[]>([])

const refFilter = ref('')
const pathFilter = ref(String(route.query.path ?? ''))
const authorFilter = ref('')
const sinceDate = ref<string>('')
const untilDate = ref<string>('')
const keyword = ref('')
const fileLimit = ref(20)
/** 高级筛选默认收起，只保留一行快捷搜索 + 筛选按钮 */
const showFilters = ref(false)
const activeFilterCount = computed(() => {
  let n = 0
  if (refFilter.value.trim()) n++
  if (pathFilter.value.trim()) n++
  if (authorFilter.value.trim()) n++
  if (sinceDate.value) n++
  if (untilDate.value) n++
  return n
})

const hasDetail = computed(() => !!route.query.sha)
const detailSha = computed(() => String(route.query.sha ?? ''))
const detail = ref<Commit | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailErrorCode = ref('')

function ttlMs(): number {
  const minutes = accountStore.currentAccount?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

const list = usePagedList<Commit, { sha: string; path: string; author: string; since: string; until: string }>({
  accountId: () => accountStore.currentAccountId,
  resource: 'commits',
  repoFullName: () => fullName.value,
  query: () => ({
    sha: refFilter.value,
    path: pathFilter.value.trim(),
    author: authorFilter.value.trim(),
    since: sinceDate.value ? new Date(sinceDate.value).toISOString() : '',
    until: untilDate.value ? new Date(`${untilDate.value}T23:59:59`).toISOString() : '',
  }),
  perPage: () => settingsStore.pageSize,
  ttlMs,
  enabled: () => !hasDetail.value,
  fetcher: async ({ accountId: accId, query, page, perPage }) => {
    const result = await fetchCommits(
      accId,
      props.owner,
      props.repoName,
      { sha: query.sha || undefined, path: query.path || undefined, author: query.author || undefined, since: query.since || undefined, until: query.until || undefined, page, perPage },
    )
    return { items: result.items, hasMore: result.hasMore, total: result.total }
  },
  watchKey: () =>
    JSON.stringify([accountStore.currentAccountId, props.owner, props.repoName, refFilter.value, pathFilter.value.trim(), authorFilter.value.trim(), sinceDate.value, untilDate.value, hasDetail.value, settingsStore.pageSize]),
})

const filteredItems = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return list.items.value
  return list.items.value.filter((c) => `${c.message} ${c.authorName} ${c.sha}`.toLowerCase().includes(q))
})

const linkedIssues = computed(() => {
  if (!detail.value) return []
  const text = detail.value.message
  const issues = new Set<string>()
  const prs = new Set<number>()
  for (const m of text.matchAll(/(?:^|[^\w/])#([A-Za-z0-9]{2,})/g)) issues.add(m[1])
  for (const m of text.matchAll(/!(\d+)/g)) prs.add(Number(m[1]))
  const list: Array<{ type: 'issue' | 'pr'; number: string | number; url: string }> = Array.from(issues).map((n) => ({
    type: 'issue' as const,
    number: n,
    url: `https://gitee.com/${fullName.value}/issues/${n}`,
  }))
  for (const n of prs) list.push({ type: 'pr', number: n, url: `https://gitee.com/${fullName.value}/pulls/${n}` })
  return list
})

const visibleFiles = computed(() => (detail.value?.files ?? []).slice(0, fileLimit.value))
const hasMoreFiles = computed(() => (detail.value?.files?.length ?? 0) > fileLimit.value)

async function loadAuxRefs() {
  if (!accountId.value) return
  const [b, tg] = await Promise.allSettled([
    fetchBranches(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100, defaultBranch: props.repoInfo.defaultBranch }),
    fetchTags(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100 }),
  ])
  if (b.status === 'fulfilled') branches.value = b.value.items
  if (tg.status === 'fulfilled') tags.value = tg.value.items
}

async function loadDetail() {
  if (!detailSha.value || !accountId.value) {
    detail.value = null
    return
  }
  detailLoading.value = true
  detailError.value = ''
  detailErrorCode.value = ''
  fileLimit.value = 20
  try {
    const result = await cachedFetch<Commit>({
      accountId: accountId.value,
      resource: 'commit',
      repoFullName: fullName.value,
      query: { sha: detailSha.value },
      ttlMs: ttlMs(),
      allowStale: true,
      fetcher: () => fetchCommit(accountId.value, props.owner, props.repoName, detailSha.value),
    })
    detail.value = result.data
  } catch (err) {
    const apiError = toGiteeApiError(err)
    detailError.value = apiError.message
    detailErrorCode.value = apiError.code
    detail.value = null
  } finally {
    detailLoading.value = false
  }
}

function openCommit(sha: string) {
  void router.push({ path: route.path, query: { ...route.query, tab: 'commits', sha } })
}

function backToList() {
  const query = { ...route.query }
  delete query.sha
  query.tab = 'commits'
  void router.push({ path: route.path, query })
}

function resetFilters() {
  refFilter.value = ''
  pathFilter.value = ''
  authorFilter.value = ''
  sinceDate.value = ''
  untilDate.value = ''
  keyword.value = ''
}

function fileStatusLabel(status: string): string {
  const map: Record<string, string> = { added: 'A', modified: 'M', removed: 'D', renamed: 'R', copied: 'C', changed: 'M' }
  return map[status] ?? status.charAt(0).toUpperCase()
}

function openLinked(link: { type: 'issue' | 'pr'; number: string | number }) {
  if (link.type === 'issue') void router.push({ path: route.path, query: { tab: 'issues', number: String(link.number) } })
  else void router.push({ path: route.path, query: { tab: 'pulls', number: String(link.number) } })
}

watch(
  () => [route.query.sha, route.query.path] as const,
  ([sha, path]) => {
    if (path !== undefined && String(path ?? '') !== pathFilter.value) pathFilter.value = String(path ?? '')
    if (sha) void loadDetail()
  },
  { immediate: true },
)

watch(
  () => [props.owner, props.repoName, accountStore.currentAccountId] as const,
  () => {
    void loadAuxRefs()
    if (hasDetail.value) void loadDetail()
  },
)

onMounted(() => {
  void loadAuxRefs()
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; min-width: 0">
    <!-- 提交详情 -->
    <template v-if="hasDetail">
      <div class="gm-card">
        <div class="gm-flex-wrap gm-flex gm-mb-12">
          <el-button size="small" @click="backToList"><el-icon><ArrowLeft /></el-icon><span>{{ t('commit.backToList') }}</span></el-button>
          <span class="gm-grow" />
          <CopyText v-if="detail" :text="detail.sha" :label="t('commit.copySha')" size="small" />
          <el-button v-if="detail?.htmlUrl" size="small" @click="openExternalUrl(detail.htmlUrl)"><el-icon><Link /></el-icon><span>{{ t('commit.openInGitee') }}</span></el-button>
          <el-button v-if="detail?.htmlUrl" size="small" @click="openExternalUrl(`${detail.htmlUrl}.patch`)"><el-icon><Download /></el-icon><span>{{ t('commit.downloadPatch') }}</span></el-button>
        </div>
        <StateBlock :loading="detailLoading" :error="detailError" :error-code="detailErrorCode" @retry="loadDetail">
          <template v-if="detail">
            <h3 style="margin: 0 0 8px; font-size: 16px; word-break: break-word; white-space: pre-wrap">{{ detail.message }}</h3>
            <div class="gm-detail-meta" style="margin-bottom: 10px">
              <span>{{ t('commit.commitHash') }}：<span class="gm-mono">{{ detail.sha }}</span></span>
            </div>
            <dl class="gm-meta-grid">
              <div><dt>{{ t('commit.author') }}</dt><dd>{{ detail.authorName }} <span v-if="detail.authorEmail" class="gm-small gm-muted">&lt;{{ detail.authorEmail }}&gt;</span></dd></div>
              <div><dt>{{ t('commit.authoredAt') }}</dt><dd>{{ formatDateTime(detail.authoredAt, settingsStore.locale) }}</dd></div>
              <div v-if="detail.committerName"><dt>{{ t('commit.committer') }}</dt><dd>{{ detail.committerName }} <span v-if="detail.committerEmail" class="gm-small gm-muted">&lt;{{ detail.committerEmail }}&gt;</span></dd></div>
              <div v-if="detail.committedAt"><dt>{{ t('commit.date') }}</dt><dd>{{ formatDateTime(detail.committedAt, settingsStore.locale) }}</dd></div>
              <div v-if="detail.stats"><dt>{{ t('commit.stats') }}</dt><dd>{{ t('commit.changedFiles') }} {{ detail.stats.total }} · +{{ detail.stats.additions }} / -{{ detail.stats.deletions }}</dd></div>
              <div v-if="detail.parentShas.length">
                <dt>{{ t('commit.parents') }}</dt>
                <dd class="gm-flex-wrap gm-flex" style="gap: 4px">
                  <button v-for="parent in detail.parentShas" :key="parent" class="gm-link-btn gm-mono gm-small" @click="openCommit(parent)">{{ shortSha(parent) }}</button>
                </dd>
              </div>
            </dl>
            <div v-if="linkedIssues.length" class="gm-mt-12">
              <div class="gm-small gm-muted gm-mb-8">{{ t('commit.linkedRefs') }}</div>
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <button v-for="link in linkedIssues" :key="link.type + link.number" class="gm-chip primary" style="cursor: pointer" @click="openLinked(link)">
                  {{ link.type === 'issue' ? `#${link.number}` : `!${link.number}` }}
                </button>
              </div>
            </div>
          </template>
        </StateBlock>
      </div>

      <div v-if="detail && !detailLoading" class="gm-card">
        <div class="gm-card-title">
          <span>{{ t('commit.filesChanged') }}（{{ detail.files?.length ?? 0 }}）</span>
        </div>
        <div v-if="!detail.files?.length" class="gm-empty" style="padding: 16px">
          <el-icon class="gm-empty-icon"><Files /></el-icon>
          <p>{{ t('commit.noFiles') }}</p>
        </div>
        <div v-else>
          <div v-for="file in visibleFiles" :key="file.filename" class="gm-diff-file">
            <div class="gm-diff-file-head">
              <span class="gm-chip" :class="file.status === 'added' ? 'success' : file.status === 'removed' ? 'danger' : 'info'">{{ fileStatusLabel(file.status) }}</span>
              <span class="gm-mono gm-small gm-break gm-grow" style="font-weight: 600">{{ file.filename }}</span>
              <span class="gm-small" style="color: var(--gm-success)">+{{ file.additions }}</span>
              <span class="gm-small" style="color: var(--gm-danger)">-{{ file.deletions }}</span>
            </div>
            <DiffView v-if="file.patch" :patch="file.patch" :max-height="'360px'" />
            <div v-else class="gm-small gm-muted" style="padding: 10px 12px">{{ t('commit.noPatch') }}</div>
          </div>
          <div v-if="hasMoreFiles" style="text-align: center; margin-top: 8px">
            <el-button size="small" @click="fileLimit = (detail.files?.length ?? 0)">{{ t('commit.showAllFiles') }}（{{ (detail.files?.length ?? 0) - visibleFiles.length }}）</el-button>
          </div>
        </div>
      </div>
    </template>

    <!-- 提交列表 -->
    <template v-else>
      <div class="gm-card">
        <div class="gm-toolbar">
          <el-input v-model="keyword" :placeholder="t('commit.keywordPlaceholder')" clearable style="max-width: 280px; flex: 1 1 160px; min-width: 120px">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <span class="gm-toolbar-spacer" />
          <el-button size="small" :loading="list.refreshing.value" @click="list.refresh()"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
          <FilterToggle :expanded="showFilters" :count="activeFilterCount" @toggle="showFilters = !showFilters" />
        </div>
        <div v-show="showFilters" class="gm-filters" style="margin-top: 12px">
          <div class="gm-filter-item">
            <label>{{ t('commit.branch') }}</label>
            <el-select v-model="refFilter" filterable allow-create clearable :placeholder="t('commit.allBranches')">
              <el-option :label="t('commit.allBranches')" value="" />
              <el-option v-for="b in branches" :key="b.name" :label="b.name" :value="b.name" />
              <el-option v-for="tag in tags" :key="'t-' + tag.name" :label="tag.name" :value="tag.name" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('commit.path') }}</label>
            <el-input v-model="pathFilter" :placeholder="t('commit.pathPlaceholder')" clearable />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('commit.author') }}</label>
            <el-input v-model="authorFilter" :placeholder="t('commit.authorPlaceholder')" clearable />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('commit.since') }}</label>
            <el-date-picker v-model="sinceDate" type="date" value-format="YYYY-MM-DD" :placeholder="t('commit.since')" style="width: 100%" />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('commit.until') }}</label>
            <el-date-picker v-model="untilDate" type="date" value-format="YYYY-MM-DD" :placeholder="t('commit.until')" style="width: 100%" />
          </div>
          <div class="gm-flex-wrap gm-flex" style="align-items: flex-end">
            <el-button size="small" @click="resetFilters">{{ t('commit.resetFilters') }}</el-button>
          </div>
        </div>
      </div>

      <div v-if="list.stale.value && list.error.value" class="gm-alert-banner" role="status">{{ t('common.staleCache') }}<el-button text size="small" @click="list.refresh()">{{ t('common.retry') }}</el-button></div>

      <StateBlock
        :loading="list.loading.value"
        :error="!list.items.value.length ? list.error.value : ''"
        :error-code="!list.items.value.length ? list.errorCode.value : ''"
        :empty="!list.loading.value && !filteredItems.length"
        :empty-text="keyword ? t('common.noData') : t('commit.empty')"
        @retry="list.refresh()"
      >
        <div class="gm-list">
          <div v-for="commit in filteredItems" :key="commit.sha" class="gm-list-row clickable" style="padding: 10px 12px" role="button" tabindex="0" @click="openCommit(commit.sha)" @keydown.enter="openCommit(commit.sha)">
            <div class="gm-grow" style="min-width: 0">
              <div style="font-weight: 600; word-break: break-word">{{ commit.message.split('\n')[0] }}</div>
              <div class="gm-flex-wrap gm-flex gm-small gm-muted gm-mt-8" style="gap: 4px 12px">
                <span>{{ commit.authorName }}</span>
                <span :title="formatDateTime(commit.authoredAt, settingsStore.locale)">{{ formatRelative(commit.authoredAt, settingsStore.locale) }}</span>
                <span v-if="commit.files?.length">{{ commit.files.length }} files</span>
              </div>
            </div>
            <span class="gm-mono gm-small gm-chip">{{ shortSha(commit.sha) }}</span>
          </div>
        </div>
        <LoadMore :loading="list.loadingMore.value" :has-more="list.hasMore.value" @load="list.loadMore()" />
      </StateBlock>
    </template>
  </div>
</template>
