<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Plus, ArrowLeft, ArrowRight, ArrowDown, Link, Edit, Delete, ChatDotRound, Files, Connection, CircleCheck, Warning, View, Share, Finished } from '@element-plus/icons-vue'
import type { CheckRun, Commit, Issue, PrComment, PrFile, PrOperateLog, PullRequest, Repo } from '@/shared/types'
import { formatDateTime, formatRelative, shortSha, isLightColor, normalizeHexColor } from '@/shared/format'
import { cachedFetch, invalidateCache } from '@/storage/cache'
import {
  createPull,
  createPullComment,
  deletePullComment,
  fetchBranches,
  fetchCheckRuns,
  fetchPull,
  fetchPullCommits,
  fetchPullComments,
  fetchPullFiles,
  fetchPullIssues,
  fetchPullOperateLogs,
  fetchPulls,
  mergePull,
  resolvePullComment,
  reviewPull,
  testPull,
  updatePull,
  updatePullComment,
} from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { usePagedList } from '@/composables/usePagedList'
import { useFormDraft } from '@/composables/useFormDraft'
import { usePersistentState } from '@/composables/usePersistentState'
import { openExternalUrl } from '@/platform/files'
import MarkdownView from '@/components/common/MarkdownView.vue'
import DiffView from '@/components/common/DiffView.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import LoadMore from '@/components/common/LoadMore.vue'
import FilterToggle from '@/components/common/FilterToggle.vue'

const props = defineProps<{
  owner: string
  repoName: string
  repoInfo: Repo
  canWrite: boolean
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()
const logStore = useLogStore()

const fullName = computed(() => `${props.owner}/${props.repoName}`)
const accountId = computed(() => accountStore.currentAccountId)
const currentLogin = computed(() => accountStore.currentAccount?.login ?? '')

const hasDetail = computed(() => !!route.query.number)
const detailNumber = computed(() => Number(route.query.number ?? 0))

/** 高级筛选默认收起，只保留一行搜索、状态选择与筛选按钮 */
const showFilters = ref(false)
const defaultPullFilters = () => ({
  state: 'open',
  author: '',
  assignee: '',
  tester: '',
  labels: '',
  head: '',
  base: '',
  since: '',
  sort: 'created',
  direction: 'desc' as 'asc' | 'desc',
  keyword: '',
})
const filters = reactive(defaultPullFilters())
usePersistentState(() => `${accountId.value || 'guest'}:pulls:${fullName.value}`, filters, defaultPullFilters)

function ttlMs(): number {
  const minutes = accountStore.currentAccount?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

const activeFilterCount = computed(() => {
  let n = 0
  if (filters.author.trim()) n++
  if (filters.assignee.trim()) n++
  if (filters.tester.trim()) n++
  if (filters.labels.trim()) n++
  if (filters.head.trim()) n++
  if (filters.base.trim()) n++
  if (filters.since) n++
  if (filters.sort !== 'created') n++
  if (filters.direction !== 'desc') n++
  return n
})

const list = usePagedList<PullRequest, typeof filters>({
  accountId: () => accountStore.currentAccountId,
  resource: 'pulls',
  repoFullName: () => fullName.value,
  query: () => ({ ...filters }),
  perPage: () => settingsStore.pageSize,
  ttlMs,
  enabled: () => !hasDetail.value,
  fetcher: async ({ accountId: accId, query, page, perPage }) => {
    const result = await fetchPulls(accId, props.owner, props.repoName, {
      state: query.state,
      author: query.author.trim() || undefined,
      assignee: query.assignee.trim() || undefined,
      tester: query.tester.trim() || undefined,
      labels: query.labels.trim() || undefined,
      head: query.head.trim() || undefined,
      base: query.base.trim() || undefined,
      since: query.since ? new Date(query.since).toISOString() : undefined,
      sort: query.sort,
      direction: query.direction,
      page,
      perPage,
    })
    return { items: result.items, hasMore: result.hasMore, total: result.total }
  },
  watchKey: () =>
    JSON.stringify([
      accountStore.currentAccountId, props.owner, props.repoName, filters.state, filters.author.trim(), filters.assignee.trim(),
      filters.tester.trim(), filters.labels.trim(), filters.head.trim(), filters.base.trim(), filters.since, filters.sort, filters.direction, filters.keyword.trim(), hasDetail.value, settingsStore.pageSize,
    ]),
})

const filteredItems = computed(() => {
  const q = filters.keyword.trim().toLowerCase()
  if (!q) return list.items.value
  return list.items.value.filter((p) => `${p.title} ${p.body} ${p.sourceBranch} ${p.targetBranch} ${p.author.login}`.toLowerCase().includes(q))
})

/* ---------------- 详情 ---------------- */
const pull = ref<PullRequest | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailErrorCode = ref('')

const innerTab = ref<'overview' | 'commits' | 'files' | 'checks' | 'logs' | 'issues'>('overview')
const comments = ref<PrComment[]>([])
const commentsLoading = ref(false)
const commentsError = ref('')
const commits = ref<Commit[]>([])
const commitsLoading = ref(false)
const commitsLoaded = ref(false)
const files = ref<PrFile[]>([])
const filesLoading = ref(false)
const filesLoaded = ref(false)
const fileFilter = ref('')
const expandedFiles = ref<string[]>([])
const checks = ref<CheckRun[]>([])
const checksLoading = ref(false)
const checksLoaded = ref(false)
const checksError = ref('')
const operateLogs = ref<PrOperateLog[]>([])
const logsLoading = ref(false)
const logsLoaded = ref(false)
const linkedIssues = ref<Issue[]>([])
const issuesLoading = ref(false)
const issuesLoaded = ref(false)

const visibleFiles = computed(() => {
  const q = fileFilter.value.trim().toLowerCase()
  const list = files.value
  return q ? list.filter((f) => f.filename.toLowerCase().includes(q)) : list
})

const mergeBlockedReason = computed(() => {
  if (!pull.value) return ''
  if (pull.value.state !== 'open') return t('pr.mergeUnavailable')
  if (pull.value.mergeable === false) return t('pr.mergeBlockedConflict')
  if (pull.value.canMergeCheck === false) return t('pr.mergeBlockedCheck')
  if (!props.canWrite) return t('pr.mergeBlockedPermission')
  return ''
})

function prStateLabel(state: PullRequest['state']): string {
  if (state === 'merged') return t('pr.stateMerged')
  if (state === 'closed') return t('pr.stateClosed')
  return t('pr.stateOpen')
}
function prStateTag(state: PullRequest['state']): 'success' | 'danger' | 'info' {
  if (state === 'merged') return 'success'
  if (state === 'closed') return 'danger'
  return 'info'
}
function labelStyle(color: string) {
  const bg = normalizeHexColor(color)
  return { background: bg, color: isLightColor(bg) ? '#1f2329' : '#ffffff' }
}
function mergeableLabel(p: PullRequest): string {
  if (p.state === 'merged') return t('pr.stateMerged')
  if (p.state === 'closed') return t('pr.stateClosed')
  if (p.mergeable === false) return t('pr.mergeableNo')
  if (p.mergeable === true && p.canMergeCheck !== false) return t('pr.mergeableYes')
  if (p.canMergeCheck === false) return t('pr.mergeBlockedCheck')
  return t('pr.mergeableUnknown')
}
function mergeableTag(p: PullRequest): string {
  if (p.state === 'merged') return 'success'
  if (p.state === 'closed') return 'info'
  if (p.mergeable === false) return 'danger'
  if (p.mergeable === true) return 'success'
  return 'warning'
}

async function loadDetail(force = false) {
  if (!accountId.value || !detailNumber.value) {
    pull.value = null
    return
  }
  detailLoading.value = true
  detailError.value = ''
  detailErrorCode.value = ''
  try {
    const result = await cachedFetch<PullRequest>({
      accountId: accountId.value,
      resource: 'pull',
      repoFullName: fullName.value,
      query: { number: detailNumber.value },
      ttlMs: ttlMs(),
      force,
      allowStale: true,
      fetcher: () => fetchPull(accountId.value, props.owner, props.repoName, detailNumber.value),
    })
    pull.value = result.data
    commentBody.value = ''
    commentDraft.markClean()
    if (commentDraft.restore()) ui.info(t('common.draftRestored'))
    await loadComments()
  } catch (err) {
    const apiError = toGiteeApiError(err)
    detailError.value = apiError.message
    detailErrorCode.value = apiError.code
    pull.value = null
  } finally {
    detailLoading.value = false
  }
}

async function loadComments() {
  if (!accountId.value || !detailNumber.value) return
  commentsLoading.value = true
  commentsError.value = ''
  try {
    const result = await fetchPullComments(accountId.value, props.owner, props.repoName, detailNumber.value, { page: 1, perPage: 100 })
    comments.value = result.items
  } catch (err) {
    commentsError.value = toGiteeApiError(err).message
  } finally {
    commentsLoading.value = false
  }
}

async function ensureCommits() {
  if (!accountId.value || commitsLoaded.value) return
  commitsLoading.value = true
  try {
    commits.value = await fetchPullCommits(accountId.value, props.owner, props.repoName, detailNumber.value)
    commitsLoaded.value = true
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  } finally {
    commitsLoading.value = false
  }
}

async function ensureFiles() {
  if (!accountId.value || filesLoaded.value) return
  filesLoading.value = true
  try {
    files.value = await fetchPullFiles(accountId.value, props.owner, props.repoName, detailNumber.value)
    filesLoaded.value = true
    expandedFiles.value = files.value.slice(0, 3).map((f) => f.filename)
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  } finally {
    filesLoading.value = false
  }
}

async function ensureChecks() {
  if (!accountId.value || checksLoaded.value) return
  checksLoading.value = true
  checksError.value = ''
  try {
    const headRef = pull.value?.headSha || pull.value?.sourceBranch
    if (!headRef) throw new Error(t('pr.checkRunsUnavailable'))
    checks.value = await fetchCheckRuns(accountId.value, props.owner, props.repoName, headRef)
    checksLoaded.value = true
  } catch (err) {
    checksError.value = toGiteeApiError(err).message
    checks.value = []
  } finally {
    checksLoading.value = false
  }
}

async function ensureLogs() {
  if (!accountId.value || logsLoaded.value) return
  logsLoading.value = true
  try {
    operateLogs.value = await fetchPullOperateLogs(accountId.value, props.owner, props.repoName, detailNumber.value)
    logsLoaded.value = true
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  } finally {
    logsLoading.value = false
  }
}

async function ensureIssues() {
  if (!accountId.value || issuesLoaded.value) return
  issuesLoading.value = true
  try {
    linkedIssues.value = await fetchPullIssues(accountId.value, props.owner, props.repoName, detailNumber.value)
    issuesLoaded.value = true
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  } finally {
    issuesLoading.value = false
  }
}

function switchInnerTab(tab: typeof innerTab.value) {
  innerTab.value = tab
  if (tab === 'commits') void ensureCommits()
  else if (tab === 'files') void ensureFiles()
  else if (tab === 'checks') void ensureChecks()
  else if (tab === 'logs') void ensureLogs()
  else if (tab === 'issues') void ensureIssues()
}

async function refreshDetail(force = true) {
  if (!accountId.value) return
  await invalidateCache(accountId.value, { resource: 'pulls', repoFullName: fullName.value })
  await invalidateCache(accountId.value, { resource: 'pull', repoFullName: fullName.value })
  await invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value })
  commitsLoaded.value = false
  filesLoaded.value = false
  checksLoaded.value = false
  logsLoaded.value = false
  issuesLoaded.value = false
  await loadDetail(force)
  if (innerTab.value === 'commits') void ensureCommits()
  else if (innerTab.value === 'files') void ensureFiles()
  else if (innerTab.value === 'checks') void ensureChecks()
  else if (innerTab.value === 'logs') void ensureLogs()
  else if (innerTab.value === 'issues') void ensureIssues()
}

function backToList() {
  const query = { ...route.query }
  delete query.number
  query.tab = 'pulls'
  void router.push({ path: route.path, query })
}

function openPull(number: number) {
  void router.push({ path: route.path, query: { ...route.query, tab: 'pulls', number: String(number) } })
}

function resetFilters() {
  filters.state = 'open'
  filters.author = ''
  filters.assignee = ''
  filters.tester = ''
  filters.labels = ''
  filters.head = ''
  filters.base = ''
  filters.since = ''
  filters.sort = 'created'
  filters.direction = 'desc'
  filters.keyword = ''
}

/* ---------------- 批量操作 ---------------- */
const selectedPullNumbers = ref<number[]>([])
const batchBusy = ref(false)
const allPullsSelected = computed(() => filteredItems.value.length > 0 && filteredItems.value.every((item) => selectedPullNumbers.value.includes(item.number)))
const somePullsSelected = computed(() => selectedPullNumbers.value.length > 0 && !allPullsSelected.value)

function toggleSelectPull(number: number, checked: boolean) {
  if (checked) {
    if (!selectedPullNumbers.value.includes(number)) selectedPullNumbers.value = [...selectedPullNumbers.value, number]
  } else {
    selectedPullNumbers.value = selectedPullNumbers.value.filter((n) => n !== number)
  }
}

function toggleSelectAllPulls(checked: boolean) {
  selectedPullNumbers.value = checked ? filteredItems.value.map((item) => item.number) : []
}

function clearPullSelection() {
  selectedPullNumbers.value = []
}

async function batchUpdatePullState(close: boolean) {
  if (!accountId.value || !selectedPullNumbers.value.length || batchBusy.value) return
  const count = selectedPullNumbers.value.length
  try {
    await ElMessageBox.confirm(
      t(close ? 'common.batchCloseConfirm' : 'common.batchReopenConfirm', { count }),
      t('common.batchConfirmTitle'),
      { type: 'warning', confirmButtonText: t('common.confirm'), cancelButtonText: t('common.cancel') },
    )
  } catch {
    return
  }
  batchBusy.value = true
  let success = 0
  let failed = 0
  for (const number of [...selectedPullNumbers.value]) {
    try {
      await updatePull(accountId.value, props.owner, props.repoName, number, { state: close ? 'closed' : 'open' })
      success++
      await logStore.logOperation({
        module: 'repo',
        action: close ? 'pull.batch.close' : 'pull.batch.reopen',
        result: 'success',
        message: `${close ? '关闭' : '重新打开'} Pull Request ${fullName.value}#${number}`,
        accountId: accountId.value,
      })
    } catch {
      failed++
    }
  }
  if (failed) ui.warn(t('common.batchSuccess', { success, failed }))
  else ui.success(t('common.batchSuccess', { success, failed }))
  clearPullSelection()
  batchBusy.value = false
  await refreshDetail(true)
  await list.refresh()
}

watch(
  () => [accountStore.currentAccountId, props.owner, props.repoName, filters.state, filters.keyword] as const,
  () => clearPullSelection(),
)

/* ---------------- 创建 PR ---------------- */
const createDialog = ref(false)
const createSubmitting = ref(false)
const createError = ref('')
const sourceBranches = ref<Array<{ name: string }>>([])
const targetBranches = ref<Array<{ name: string }>>([])
const createForm = reactive({
  sourceRepo: '',
  sourceBranch: '',
  targetRepo: '',
  targetBranch: '',
  title: '',
  body: '',
  draft: false,
  labels: '',
  assignees: '',
  testers: '',
})
const createDraft = useFormDraft(() => `${accountId.value || 'guest'}:pr-create:${fullName.value}`, createForm)

async function openCreate() {
  createForm.sourceRepo = fullName.value
  createForm.targetRepo = fullName.value
  createForm.sourceBranch = ''
  createForm.targetBranch = props.repoInfo.defaultBranch || 'master'
  createForm.title = ''
  createForm.body = ''
  createForm.draft = false
  createForm.labels = ''
  createForm.assignees = ''
  createForm.testers = ''
  createError.value = ''
  createDialog.value = true
  createDraft.markClean()
  if (createDraft.restore()) ui.info(t('common.draftRestored'))
  if (accountId.value) {
    try {
      const branchesRes = await fetchBranches(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100, defaultBranch: props.repoInfo.defaultBranch })
      sourceBranches.value = branchesRes.items
      targetBranches.value = branchesRes.items
    } catch {
      sourceBranches.value = []
      targetBranches.value = []
    }
  }
}

async function submitCreate() {
  if (!accountId.value || createSubmitting.value) return
  createError.value = ''
  if (!createForm.title.trim()) {
    createError.value = t('pr.titleRequired')
    return
  }
  if (!createForm.sourceBranch.trim() || !createForm.targetBranch.trim()) {
    createError.value = t('pr.createNeedBranches')
    return
  }
  createSubmitting.value = true
  try {
    const sourceRepo = createForm.sourceRepo.trim() || fullName.value
    const head = sourceRepo.toLowerCase() === fullName.value.toLowerCase() ? createForm.sourceBranch.trim() : `${sourceRepo.split('/')[0]}:${createForm.sourceBranch.trim()}`
    const created = await createPull(accountId.value, props.owner, props.repoName, {
      title: createForm.title.trim(),
      head,
      base: createForm.targetBranch.trim(),
      body: createForm.body,
      draft: createForm.draft,
      labels: createForm.labels.trim() || undefined,
      assignees: createForm.assignees.trim() || undefined,
      testers: createForm.testers.trim() || undefined,
    })
    ui.success(t('pr.createSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'pull.create', result: 'success', message: `创建 Pull Request ${fullName.value}#${created.number}：${created.title}`, accountId: accountId.value })
    createDraft.clear()
    createDialog.value = false
    await invalidateCache(accountId.value, { resource: 'pulls', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value })
    openPull(created.number)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    createError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    createSubmitting.value = false
  }
}

/* ---------------- 评论 ---------------- */
const commentDraftState = reactive({ body: '' })
const commentBody = computed({
  get: () => commentDraftState.body,
  set: (value: string) => {
    commentDraftState.body = value
  },
})
const commentDraft = useFormDraft(() => `${accountId.value || 'guest'}:pr-comment:${fullName.value}:${detailNumber.value}`, commentDraftState)
const commentSubmitting = ref(false)
const commentError = ref('')

async function submitComment() {
  if (!accountId.value || !pull.value || commentSubmitting.value) return
  commentError.value = ''
  const body = commentBody.value.trim()
  if (!body) {
    commentError.value = t('pr.commentEmpty')
    return
  }
  commentSubmitting.value = true
  try {
    const created = await createPullComment(accountId.value, props.owner, props.repoName, pull.value.number, { body })
    comments.value = [...comments.value, created]
    commentBody.value = ''
    commentDraft.clear()
    ui.success(t('pr.commentSuccess'))
  } catch (err) {
    const apiError = toGiteeApiError(err)
    commentError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    commentSubmitting.value = false
  }
}

/* 行内评论 */
const inlineDialog = ref(false)
const inlineSubmitting = ref(false)
const inlineError = ref('')
const inlineForm = reactive({ path: '', position: 1, body: '' })

function openInlineComment(path = '') {
  inlineForm.path = path
  inlineForm.position = 1
  inlineForm.body = ''
  inlineError.value = ''
  inlineDialog.value = true
}

async function submitInline() {
  if (!accountId.value || !pull.value || inlineSubmitting.value) return
  inlineError.value = ''
  const body = inlineForm.body.trim()
  const path = inlineForm.path.trim()
  if (!body) {
    inlineError.value = t('pr.commentEmpty')
    return
  }
  inlineSubmitting.value = true
  try {
    try {
      const created = await createPullComment(accountId.value, props.owner, props.repoName, pull.value.number, {
        body,
        path: path || undefined,
        position: path ? Math.max(1, Number(inlineForm.position) || 1) : undefined,
        commitId: pull.value.headSha,
      })
      comments.value = [...comments.value, created]
      ui.success(t('pr.commentSuccess'))
    } catch (firstErr) {
      const apiError = toGiteeApiError(firstErr)
      if (path && ['VALIDATION_ERROR', 'CONFLICT', 'NOT_FOUND'].includes(apiError.code)) {
        const fallbackBody = `> ${path}${inlineForm.position ? `:${inlineForm.position}` : ''}\n\n${body}`
        const created = await createPullComment(accountId.value, props.owner, props.repoName, pull.value.number, { body: fallbackBody })
        comments.value = [...comments.value, created]
        ui.info(t('pr.inlineFallback'))
      } else {
        throw firstErr
      }
    }
    inlineDialog.value = false
    inlineForm.body = ''
  } catch (err) {
    const apiError = toGiteeApiError(err)
    inlineError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    inlineSubmitting.value = false
  }
}

function canModifyComment(comment: PrComment): boolean {
  return props.canWrite && !!currentLogin.value && comment.user.login === currentLogin.value
}

const commentEditVisible = ref(false)
const commentEditTarget = ref<PrComment | null>(null)
const commentEditBody = ref('')

function openCommentEdit(comment: PrComment) {
  commentEditTarget.value = comment
  commentEditBody.value = comment.body
  commentEditVisible.value = true
}

async function submitCommentEdit() {
  if (!accountId.value || !commentEditTarget.value) return
  const body = commentEditBody.value.trim()
  if (!body) {
    ui.warn(t('pr.commentEmpty'))
    return
  }
  try {
    const updated = await updatePullComment(accountId.value, props.owner, props.repoName, commentEditTarget.value.id, body)
    const idx = comments.value.findIndex((c) => c.id === updated.id)
    if (idx >= 0) comments.value[idx] = { ...comments.value[idx], body: updated.body || body }
    ui.success(t('pr.commentUpdated'))
    commentEditVisible.value = false
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

async function removeComment(comment: PrComment) {
  if (!accountId.value) return
  try {
    await ElMessageBox.confirm(t('pr.deleteCommentConfirm'), t('common.delete'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
  } catch {
    return
  }
  try {
    await deletePullComment(accountId.value, props.owner, props.repoName, comment.id)
    comments.value = comments.value.filter((c) => c.id !== comment.id)
    ui.success(t('pr.commentDeleted'))
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

async function toggleResolved(comment: PrComment) {
  if (!accountId.value) return
  try {
    await resolvePullComment(accountId.value, props.owner, props.repoName, comment.id, !comment.resolved)
    comment.resolved = !comment.resolved
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

/* ---------------- 合并 / 状态 / 审查 ---------------- */
const mergeDialog = ref(false)
const mergeSubmitting = ref(false)
const mergeError = ref('')
const mergeForm = reactive({
  method: 'merge' as 'merge' | 'squash' | 'rebase',
  pruneSourceBranch: false,
  closeRelatedIssue: false,
  title: '',
  description: '',
})

async function openMerge() {
  if (!pull.value) return
  mergeError.value = ''
  mergeForm.method = 'merge'
  mergeForm.pruneSourceBranch = false
  mergeForm.closeRelatedIssue = false
  mergeForm.title = ''
  mergeForm.description = ''
  mergeDialog.value = true
  void ensureCommits()
  void ensureFiles()
}

async function submitMerge() {
  if (!accountId.value || !pull.value || mergeSubmitting.value) return
  mergeError.value = ''
  if (pull.value.mergeable === false) {
    mergeError.value = t('pr.mergeBlockedConflict')
    return
  }
  mergeSubmitting.value = true
  try {
    await mergePull(accountId.value, props.owner, props.repoName, pull.value.number, {
      mergeMethod: mergeForm.method,
      pruneSourceBranch: mergeForm.pruneSourceBranch,
      closeRelatedIssue: mergeForm.closeRelatedIssue,
      title: mergeForm.title.trim() || undefined,
      description: mergeForm.description.trim() || undefined,
    })
    ui.success(t('pr.mergeSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'pull.merge', result: 'success', message: `合并 Pull Request ${fullName.value}#${pull.value.number}（${mergeForm.method}）`, accountId: accountId.value })
    mergeDialog.value = false
    await refreshDetail(true)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    let prefix = t('pr.mergeFailed')
    if (/conflict|冲突/i.test(apiError.message)) prefix = t('pr.mergeBlockedConflict')
    else if (/permission|权限|forbidden/i.test(apiError.message)) prefix = t('pr.mergeBlockedPermission')
    else if (/protect|保护/i.test(apiError.message)) prefix = t('pr.mergeBlockedProtected')
    else if (/check|检查|status/i.test(apiError.message)) prefix = t('pr.mergeBlockedCheck')
    mergeError.value = `${prefix}：${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    mergeSubmitting.value = false
  }
}

async function togglePullState(close: boolean) {
  if (!accountId.value || !pull.value) return
  if (close) {
    try {
      await ElMessageBox.confirm(t('pr.closeConfirm', { number: pull.value.number }), t('pr.close'), {
        type: 'warning',
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
      })
    } catch {
      return
    }
  }
  try {
    await updatePull(accountId.value, props.owner, props.repoName, pull.value.number, { state: close ? 'closed' : 'open' })
    ui.success(close ? t('pr.closeSuccess') : t('pr.reopenSuccess'))
    await refreshDetail(true)
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

async function reviewPass(force = false) {
  if (!accountId.value || !pull.value) return
  try {
    await ElMessageBox.confirm(force ? `${t('pr.forceReview')}：${t('pr.reviewPassConfirm', { number: pull.value.number })}` : t('pr.reviewPassConfirm', { number: pull.value.number }), t('pr.reviewPass'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  try {
    await reviewPull(accountId.value, props.owner, props.repoName, pull.value.number, force)
    ui.success(force ? t('pr.reviewPassedForce') : t('pr.reviewPassed'))
    await refreshDetail(true)
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

async function testPass() {
  if (!accountId.value || !pull.value) return
  try {
    await ElMessageBox.confirm(t('pr.testPassConfirm', { number: pull.value.number }), t('pr.testPass'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  try {
    await testPull(accountId.value, props.owner, props.repoName, pull.value.number)
    ui.success(t('pr.testPassed'))
    await refreshDetail(true)
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

function showBranchSyncInfo() {
  void ElMessageBox.alert(t('pr.branchSyncUnsupported'), t('pr.branchSync'), { confirmButtonText: t('common.ok'), type: 'info' })
}

function toggleFileExpand(filename: string) {
  expandedFiles.value = expandedFiles.value.includes(filename) ? expandedFiles.value.filter((f) => f !== filename) : [...expandedFiles.value, filename]
}

function issueTitle(link: Issue): string {
  return link.title
}

function openLinkedIssue(issue: Issue) {
  void router.push({ path: route.path, query: { tab: 'issues', number: String(issue.number) } })
}

function prFileStatusLabel(status: string): string {
  const map: Record<string, string> = { added: 'A', modified: 'M', removed: 'D', renamed: 'R', copied: 'C' }
  return map[status] ?? status.charAt(0).toUpperCase()
}

watch(
  () => detailNumber.value,
  (value) => {
    innerTab.value = 'overview'
    if (value) void loadDetail(false)
  },
)

watch(
  () => [props.owner, props.repoName, accountStore.currentAccountId] as const,
  () => {
    if (hasDetail.value) void loadDetail(false)
  },
)

onMounted(() => {
  if (hasDetail.value) void loadDetail(false)
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; min-width: 0">
    <!-- ============ 详情 ============ -->
    <template v-if="hasDetail">
      <div class="gm-card">
        <div class="gm-flex-wrap gm-flex">
          <el-button size="small" @click="backToList"><el-icon><ArrowLeft /></el-icon><span>{{ t('pr.back') }}</span></el-button>
          <span class="gm-grow" />
          <el-button size="small" :loading="detailLoading" @click="refreshDetail(true)"><el-icon><Refresh /></el-icon><span>{{ t('pr.refresh') }}</span></el-button>
          <el-button v-if="pull" size="small" @click="openExternalUrl(pull.htmlUrl)"><el-icon><Link /></el-icon><span>{{ t('pr.openInGitee') }}</span></el-button>
        </div>
      </div>

      <StateBlock :loading="detailLoading && !pull" :error="!pull ? detailError : ''" :error-code="detailErrorCode" @retry="loadDetail(true)">
        <template v-if="pull">
          <div class="gm-detail-header">
            <div class="gm-detail-title-row">
              <span class="gm-chip" :class="prStateTag(pull.state)">{{ prStateLabel(pull.state) }}</span>
              <span v-if="pull.draft && pull.state === 'open'" class="gm-chip">{{ t('pr.draftTag') }}</span>
              <h2 class="gm-detail-title gm-break">#{{ pull.number }} {{ pull.title }}</h2>
              <span class="gm-chip" :class="mergeableTag(pull)">{{ mergeableLabel(pull) }}</span>
            </div>
            <div class="gm-detail-meta">
              <span><img v-if="pull.author.avatarUrl" :src="pull.author.avatarUrl" class="gm-avatar" style="width: 20px; height: 20px" alt="" referrerpolicy="no-referrer" />{{ pull.author.login }}</span>
              <span>{{ t('pr.createdBy', { login: pull.author.login, time: formatDateTime(pull.createdAt, settingsStore.locale) }) }}</span>
              <span>{{ t('common.updatedAt') }} {{ formatRelative(pull.updatedAt, settingsStore.locale) }}</span>
              <span v-if="pull.mergedAt">{{ t('pr.mergedAt', { time: formatDateTime(pull.mergedAt, settingsStore.locale) }) }}</span>
              <span v-if="pull.closedAt && !pull.mergedAt">{{ t('pr.closedAt', { time: formatDateTime(pull.closedAt, settingsStore.locale) }) }}</span>
            </div>
            <div class="gm-flex-wrap gm-flex" style="gap: 6px">
              <span class="gm-chip primary gm-mono">{{ pull.sourceRepo && pull.sourceRepo !== pull.repoFullName ? `${pull.sourceRepo}:` : '' }}{{ pull.sourceBranch }}</span>
              <el-icon><ArrowRight /></el-icon>
              <span class="gm-chip gm-mono">{{ pull.targetBranch }}</span>
            </div>
            <div v-if="pull.labels.length" class="gm-flex-wrap gm-flex" style="gap: 4px">
              <span v-for="label in pull.labels" :key="label.name" class="gm-label-chip" :style="labelStyle(label.color)">{{ label.name }}</span>
            </div>
            <div class="gm-flex-wrap gm-flex">
              <el-button v-if="pull.state === 'open' && canWrite" size="small" type="primary" :disabled="!!mergeBlockedReason" @click="openMerge">
                <el-icon><Finished /></el-icon><span>{{ t('pr.merge') }}</span>
              </el-button>
              <el-button v-if="pull.state === 'open' && canWrite" size="small" type="warning" plain @click="togglePullState(true)"><el-icon><Close /></el-icon><span>{{ t('pr.close') }}</span></el-button>
              <el-button v-if="pull.state === 'closed' && canWrite" size="small" type="primary" plain @click="togglePullState(false)"><el-icon><Refresh /></el-icon><span>{{ t('pr.reopen') }}</span></el-button>
              <el-button size="small" @click="showBranchSyncInfo">{{ t('pr.branchSync') }}</el-button>
              <el-button size="small" @click="openInlineComment('')">{{ t('pr.inlineComment') }}</el-button>
            </div>
            <div v-if="mergeBlockedReason && pull.state === 'open'" class="gm-small" style="color: var(--gm-warning)">{{ mergeBlockedReason }}</div>
            <div v-if="pull.mergeState" class="gm-small gm-tertiary">{{ t('pr.mergeable') }}：{{ pull.mergeState }}</div>
          </div>

          <div class="gm-card gm-card-flush">
            <div class="gm-tabs" style="padding: 0 8px">
              <button class="gm-tab" :class="{ active: innerTab === 'overview' }" @click="switchInnerTab('overview')">{{ t('pr.tabOverview') }}</button>
              <button class="gm-tab" :class="{ active: innerTab === 'commits' }" @click="switchInnerTab('commits')">{{ t('pr.tabCommits') }}<span v-if="commitsLoaded" class="gm-chip">{{ commits.length }}</span></button>
              <button class="gm-tab" :class="{ active: innerTab === 'files' }" @click="switchInnerTab('files')">{{ t('pr.tabFiles') }}<span v-if="filesLoaded" class="gm-chip">{{ files.length }}</span></button>
              <button class="gm-tab" :class="{ active: innerTab === 'checks' }" @click="switchInnerTab('checks')">{{ t('pr.tabChecks') }}</button>
              <button class="gm-tab" :class="{ active: innerTab === 'issues' }" @click="switchInnerTab('issues')">{{ t('pr.tabIssues') }}<span v-if="issuesLoaded" class="gm-chip">{{ linkedIssues.length }}</span></button>
              <button class="gm-tab" :class="{ active: innerTab === 'logs' }" @click="switchInnerTab('logs')">{{ t('pr.tabLogs') }}</button>
            </div>
          </div>

          <!-- 描述与评论 -->
          <div v-if="innerTab === 'overview'" class="gm-pr-grid">
            <div class="gm-flex-col" style="gap: 14px; min-width: 0">
              <div class="gm-card">
                <div class="gm-card-title">{{ t('pr.tabOverview') }}</div>
                <MarkdownView :source="pull.body" :empty-text="t('pr.noBody')" />
                <div v-if="pull.refPullRequests?.length" class="gm-mt-8">
                  <div class="gm-small gm-muted">{{ t('commit.linkedRefs') }}</div>
                  <div class="gm-flex-wrap gm-flex" style="gap: 4px; margin-top: 4px">
                    <span v-for="ref in pull.refPullRequests" :key="ref.number" class="gm-chip">#{{ ref.number }} {{ ref.title }}</span>
                  </div>
                </div>
              </div>

              <div class="gm-card">
                <div class="gm-card-title">
                  <span><el-icon><ChatDotRound /></el-icon> {{ t('pr.comments') }}（{{ comments.length }}）</span>
                </div>
                <div v-if="commentsLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
                <div v-else-if="commentsError" class="gm-small" style="color: var(--gm-danger)">{{ commentsError }}</div>
                <div v-else-if="!comments.length" class="gm-small gm-muted">{{ t('pr.noComments') }}</div>
                <div v-else class="gm-list" style="gap: 10px">
                  <div v-for="comment in comments" :key="comment.id" class="gm-list-row" style="flex-direction: column; align-items: stretch; gap: 6px">
                    <div class="gm-flex-between">
                      <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                        <img v-if="comment.user.avatarUrl" :src="comment.user.avatarUrl" class="gm-avatar" style="width: 22px; height: 22px" alt="" referrerpolicy="no-referrer" />
                        <span style="font-weight: 600">{{ comment.user.login }}</span>
                        <span class="gm-small gm-tertiary">{{ formatRelative(comment.createdAt, settingsStore.locale) }}</span>
                        <span v-if="comment.path" class="gm-chip info gm-mono">{{ comment.path }}<template v-if="comment.position">:{{ comment.position }}</template></span>
                        <span v-if="comment.path && comment.resolved" class="gm-chip success">{{ t('pr.resolved') }}</span>
                        <span v-if="comment.path && comment.resolved === false" class="gm-chip warning">{{ t('pr.unresolved') }}</span>
                      </div>
                      <div class="gm-flex">
                        <el-button v-if="comment.path && canWrite" size="small" text @click="toggleResolved(comment)">{{ comment.resolved ? t('pr.unresolve') : t('pr.resolve') }}</el-button>
                        <el-button v-if="canModifyComment(comment)" size="small" text @click="openCommentEdit(comment)"><el-icon><Edit /></el-icon></el-button>
                        <el-button v-if="canModifyComment(comment)" size="small" text type="danger" @click="removeComment(comment)"><el-icon><Delete /></el-icon></el-button>
                      </div>
                    </div>
                    <MarkdownView :source="comment.body" />
                  </div>
                </div>
              </div>

              <div class="gm-card">
                <div class="gm-card-title">{{ t('pr.comments') }}</div>
                <el-input v-model="commentBody" type="textarea" :rows="4" :placeholder="t('pr.commentPlaceholder')" />
                <el-alert v-if="commentError" type="error" :title="commentError" :closable="false" show-icon class="gm-mt-8" />
                <div class="gm-flex-wrap gm-flex gm-mt-8">
                  <el-button type="primary" :loading="commentSubmitting" :disabled="!canWrite" @click="submitComment">{{ t('pr.commentSubmit') }}</el-button>
                  <el-button @click="openInlineComment('')">{{ t('pr.inlineComment') }}</el-button>
                  <span class="gm-small gm-tertiary">{{ t('pr.inlineHint') }}</span>
                </div>
                <div v-if="!canWrite" class="gm-small gm-tertiary gm-mt-8">{{ t('issue.actionNeedPermissions') }}</div>
              </div>
            </div>

            <div class="gm-flex-col" style="gap: 14px; min-width: 0">
              <div class="gm-card">
                <div class="gm-card-title">{{ t('pr.review') }}</div>
                <div class="gm-small gm-muted gm-mb-8">{{ t('pr.reviewers') }}</div>
                <div v-if="pull.assignees.length" class="gm-flex-col" style="gap: 6px; margin-bottom: 10px">
                  <div v-for="u in pull.assignees" :key="u.login" class="gm-flex-between">
                    <span class="gm-flex"><img v-if="u.avatarUrl" :src="u.avatarUrl" class="gm-avatar" style="width: 20px; height: 20px" alt="" referrerpolicy="no-referrer" />{{ u.login }}</span>
                    <span class="gm-chip" :class="u.accepted ? 'success' : 'warning'">{{ u.accepted ? t('pr.accepted') : t('pr.pending') }}</span>
                  </div>
                </div>
                <div v-else class="gm-small gm-muted gm-mb-8">{{ t('pr.noReviewers') }}</div>
                <div class="gm-small gm-muted gm-mb-8">{{ t('pr.testers') }}</div>
                <div v-if="pull.testers.length" class="gm-flex-col" style="gap: 6px; margin-bottom: 10px">
                  <div v-for="u in pull.testers" :key="u.login" class="gm-flex-between">
                    <span class="gm-flex"><img v-if="u.avatarUrl" :src="u.avatarUrl" class="gm-avatar" style="width: 20px; height: 20px" alt="" referrerpolicy="no-referrer" />{{ u.login }}</span>
                    <span class="gm-chip" :class="u.accepted ? 'success' : 'warning'">{{ u.accepted ? t('pr.accepted') : t('pr.pending') }}</span>
                  </div>
                </div>
                <div v-else class="gm-small gm-muted gm-mb-8">{{ t('pr.noTesters') }}</div>
                <div v-if="pull.milestone" class="gm-small gm-muted gm-mb-8">{{ t('pr.milestone') }}：{{ pull.milestone.title }}</div>
                <div class="gm-flex-wrap gm-flex">
                  <el-button v-if="canWrite" size="small" type="success" plain @click="reviewPass(false)"><el-icon><CircleCheck /></el-icon><span>{{ t('pr.reviewPass') }}</span></el-button>
                  <el-button v-if="canWrite" size="small" type="warning" plain @click="testPass"><el-icon><Finished /></el-icon><span>{{ t('pr.testPass') }}</span></el-button>
                </div>
                <div v-if="canWrite && pull.testers.length === 0 && pull.assignees.length === 0" class="gm-small gm-tertiary gm-mt-8">{{ t('pr.forceReviewHint') }}</div>
                <div class="gm-small gm-tertiary gm-mt-8">{{ t('pr.reviewStatusNote') }}</div>
              </div>
              <div class="gm-card">
                <dl class="gm-meta-grid">
                  <div><dt>{{ t('pr.source') }}</dt><dd class="gm-mono gm-small">{{ pull.sourceRepo && pull.sourceRepo !== pull.repoFullName ? `${pull.sourceRepo}:` : '' }}{{ pull.sourceBranch }}</dd></div>
                  <div><dt>{{ t('pr.target') }}</dt><dd class="gm-mono gm-small">{{ pull.targetBranch }}</dd></div>
                  <div v-if="pull.headSha"><dt>{{ t('pr.headSha') }}</dt><dd class="gm-mono gm-small">{{ shortSha(pull.headSha) }}</dd></div>
                  <div v-if="pull.baseSha"><dt>{{ t('pr.baseSha') }}</dt><dd class="gm-mono gm-small">{{ shortSha(pull.baseSha) }}</dd></div>
                  <div><dt>{{ t('pr.mergeable') }}</dt><dd><span class="gm-chip" :class="mergeableTag(pull)">{{ mergeableLabel(pull) }}</span></dd></div>
                </dl>
              </div>
            </div>
          </div>

          <!-- 提交 -->
          <div v-else-if="innerTab === 'commits'" class="gm-card">
            <div class="gm-card-title">{{ t('pr.commits') }}<el-button size="small" text @click="commitsLoaded = false; ensureCommits()"><el-icon><Refresh /></el-icon></el-button></div>
            <div v-if="commitsLoading && !commits.length" class="gm-small gm-muted">{{ t('common.loading') }}</div>
            <div v-else-if="!commits.length" class="gm-empty">{{ t('pr.noCommits') }}</div>
            <div v-else class="gm-list">
              <div v-for="commit in commits" :key="commit.sha" class="gm-list-row" style="padding: 8px 10px">
                <div class="gm-grow" style="min-width: 0">
                  <div style="font-weight: 500; word-break: break-word">{{ commit.message.split('\n')[0] }}</div>
                  <div class="gm-small gm-muted gm-mt-8">{{ commit.authorName }} · {{ formatDateTime(commit.authoredAt, settingsStore.locale) }}</div>
                </div>
                <span class="gm-mono gm-small gm-chip">{{ shortSha(commit.sha) }}</span>
              </div>
            </div>
          </div>

          <!-- 文件变更 -->
          <div v-else-if="innerTab === 'files'" class="gm-card">
            <div class="gm-card-title">
              <span>{{ t('pr.files') }}（{{ files.length }}）</span>
              <el-input v-model="fileFilter" :placeholder="t('pr.filesFilterPlaceholder')" clearable size="small" style="width: 200px" />
            </div>
            <div class="gm-small gm-tertiary gm-mb-8">{{ t('pr.clickLineToComment') }}</div>
            <div v-if="filesLoading && !files.length" class="gm-small gm-muted">{{ t('common.loading') }}</div>
            <div v-else-if="!visibleFiles.length" class="gm-empty">{{ files.length ? t('pr.noFilesMatch') : t('pr.noFiles') }}</div>
            <div v-else>
              <div v-for="file in visibleFiles" :key="file.filename" class="gm-diff-file">
                <div class="gm-diff-file-head">
                  <button class="gm-link-btn" @click="toggleFileExpand(file.filename)"><el-icon><component :is="expandedFiles.includes(file.filename) ? ArrowDown : ArrowRight" /></el-icon></button>
                  <span class="gm-chip" :class="file.status === 'added' ? 'success' : file.status === 'removed' ? 'danger' : 'info'">{{ prFileStatusLabel(file.status) }}</span>
                  <span class="gm-mono gm-small gm-break gm-grow" style="font-weight: 600">{{ file.filename }}</span>
                  <span class="gm-small" style="color: var(--gm-success)">+{{ file.additions }}</span>
                  <span class="gm-small" style="color: var(--gm-danger)">-{{ file.deletions }}</span>
                  <el-button size="small" text @click="openInlineComment(file.filename)">{{ t('pr.commentOnLine') }}</el-button>
                </div>
                <template v-if="expandedFiles.includes(file.filename)">
                  <DiffView v-if="file.patch" :patch="file.patch" :max-height="'420px'" />
                  <div v-else class="gm-small gm-muted" style="padding: 10px 12px">{{ t('commit.noPatch') }}</div>
                </template>
              </div>
            </div>
          </div>

          <!-- 审查与检查 -->
          <div v-else-if="innerTab === 'checks'" class="gm-flex-col" style="gap: 14px">
            <div class="gm-card">
              <div class="gm-card-title">{{ t('pr.reviewStatusNote') }}</div>
              <div class="gm-small gm-tertiary">{{ t('pr.reviewStatusNote') }}</div>
            </div>
            <div class="gm-card">
              <div class="gm-card-title">
                <span>{{ t('pr.checksTitle') }}</span>
                <el-button size="small" text @click="checksLoaded = false; ensureChecks()"><el-icon><Refresh /></el-icon></el-button>
              </div>
              <div v-if="checksLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
              <div v-else-if="checksError" class="gm-alert-banner">{{ t('pr.checkRunsUnavailable') }}：{{ checksError }}</div>
              <div v-else-if="!checks.length" class="gm-empty" style="padding: 14px">{{ t('pr.noChecks') }}</div>
              <div v-else class="gm-list">
                <div v-for="check in checks" :key="check.id" class="gm-list-row" style="padding: 8px 10px; align-items: center">
                  <span class="gm-chip" :class="check.conclusion === 'success' ? 'success' : check.conclusion && check.conclusion !== 'success' ? 'danger' : 'warning'">{{ check.conclusion || check.status }}</span>
                  <span class="gm-grow" style="font-weight: 500">{{ check.name }}</span>
                  <span class="gm-small gm-tertiary">{{ check.status }}</span>
                  <el-button v-if="check.htmlUrl || check.detailsUrl" size="small" text @click="openExternalUrl(check.htmlUrl || check.detailsUrl || '')">{{ t('pr.checkDetails') }}</el-button>
                </div>
              </div>
            </div>
            <div class="gm-card">
              <div class="gm-card-title">{{ t('pr.reviewAction') }}</div>
              <div class="gm-flex-wrap gm-flex">
                <el-button v-if="canWrite" type="success" plain @click="reviewPass(false)">{{ t('pr.reviewPass') }}</el-button>
                <el-button v-if="canWrite" type="warning" plain @click="reviewPass(true)">{{ t('pr.forceReview') }}</el-button>
                <el-button v-if="canWrite" @click="testPass">{{ t('pr.testPass') }}</el-button>
              </div>
              <div class="gm-small gm-tertiary gm-mt-8">{{ t('pr.forceReviewHint') }}</div>
            </div>
          </div>

          <!-- 关联 Issue -->
          <div v-else-if="innerTab === 'issues'" class="gm-card">
            <div class="gm-card-title">{{ t('pr.linkedIssues') }}<el-button size="small" text @click="issuesLoaded = false; ensureIssues()"><el-icon><Refresh /></el-icon></el-button></div>
            <div v-if="issuesLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
            <div v-else-if="!linkedIssues.length" class="gm-empty" style="padding: 14px">{{ t('pr.noLinkedIssues') }}</div>
            <div v-else class="gm-list">
              <div v-for="linked in linkedIssues" :key="linked.id" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openLinkedIssue(linked)" @keydown.enter="openLinkedIssue(linked)">
                <span class="gm-chip" :class="linked.state === 'open' ? 'success' : 'info'">{{ linked.state === 'open' ? t('issue.stateOpen') : linked.state === 'closed' ? t('issue.stateClosed') : linked.state }}</span>
                <span class="gm-grow" style="font-weight: 500">#{{ linked.number }} {{ linked.title }}</span>
              </div>
            </div>
          </div>

          <!-- 操作日志 -->
          <div v-else class="gm-card">
            <div class="gm-card-title">{{ t('pr.operateLogs') }}<el-button size="small" text @click="logsLoaded = false; ensureLogs()"><el-icon><Refresh /></el-icon></el-button></div>
            <div v-if="logsLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
            <div v-else-if="!operateLogs.length" class="gm-empty" style="padding: 14px">{{ t('pr.noOperateLogs') }}</div>
            <div v-else class="gm-list">
              <div v-for="(entry, idx) in operateLogs" :key="entry.id ?? idx" class="gm-list-row" style="padding: 8px 10px">
                <div class="gm-grow">
                  <div style="font-weight: 500">{{ entry.action || entry.content || t('common.noData') }}</div>
                  <div v-if="entry.content && entry.action" class="gm-small gm-muted">{{ entry.content }}</div>
                  <div class="gm-small gm-tertiary gm-mt-8">{{ entry.user?.login || '' }} · {{ entry.createdAt ? formatDateTime(entry.createdAt, settingsStore.locale) : '' }}</div>
                </div>
              </div>
            </div>
          </div>
        </template>
      </StateBlock>
    </template>

    <!-- ============ 列表 ============ -->
    <template v-else>
      <div class="gm-card">
        <div class="gm-toolbar">
          <el-checkbox
            v-if="canWrite && filteredItems.length"
            :model-value="allPullsSelected"
            :indeterminate="somePullsSelected"
            @change="(value: any) => toggleSelectAllPulls(!!value)"
          >
            {{ t('common.selectAll') }}
          </el-checkbox>
          <el-input v-model="filters.keyword" :placeholder="t('pr.keywordPlaceholder')" clearable style="max-width: 280px; flex: 1; min-width: 180px" />
          <el-select v-model="filters.state" style="width: 130px">
            <el-option :label="t('pr.stateOpen')" value="open" />
            <el-option :label="t('pr.stateClosed')" value="closed" />
            <el-option :label="t('pr.stateMerged')" value="merged" />
            <el-option :label="t('pr.stateAll')" value="all" />
          </el-select>
          <span class="gm-toolbar-spacer" />
          <el-button size="small" :loading="list.refreshing.value" @click="list.refresh()"><el-icon><Refresh /></el-icon><span>{{ t('pr.refresh') }}</span></el-button>
          <FilterToggle :expanded="showFilters" :count="activeFilterCount" @toggle="showFilters = !showFilters" />
          <el-button v-if="canWrite" size="small" type="primary" @click="openCreate"><el-icon><Plus /></el-icon><span>{{ t('pr.create') }}</span></el-button>
        </div>
        <div v-if="canWrite && selectedPullNumbers.length" class="gm-alert-banner info gm-mt-8" style="justify-content: space-between" role="status">
          <span>{{ t('common.selectedCount', { count: selectedPullNumbers.length }) }}</span>
          <div class="gm-flex-wrap gm-flex" style="gap: 6px">
            <el-button size="small" type="warning" plain :loading="batchBusy" @click="batchUpdatePullState(true)">{{ t('common.batchClose') }}</el-button>
            <el-button size="small" type="primary" plain :loading="batchBusy" @click="batchUpdatePullState(false)">{{ t('common.batchReopen') }}</el-button>
            <el-button size="small" text @click="clearPullSelection">{{ t('common.clearSelection') }}</el-button>
          </div>
        </div>
        <div v-show="showFilters" class="gm-filters" style="margin-top: 12px">
          <div class="gm-filter-item"><label>{{ t('pr.filterAuthor') }}</label><el-input v-model="filters.author" :placeholder="t('pr.filterAuthor')" clearable /></div>
          <div class="gm-filter-item"><label>{{ t('pr.filterAssignee') }}</label><el-input v-model="filters.assignee" :placeholder="t('pr.filterAssignee')" clearable /></div>
          <div class="gm-filter-item"><label>{{ t('pr.filterTester') }}</label><el-input v-model="filters.tester" :placeholder="t('pr.filterTester')" clearable /></div>
          <div class="gm-filter-item"><label>{{ t('pr.filterHead') }}</label><el-input v-model="filters.head" :placeholder="t('pr.sourceBranchPlaceholder')" clearable /></div>
          <div class="gm-filter-item"><label>{{ t('pr.filterBase') }}</label><el-input v-model="filters.base" :placeholder="t('pr.targetBranchPlaceholder')" clearable /></div>
          <div class="gm-filter-item"><label>{{ t('pr.filterLabels') }}</label><el-input v-model="filters.labels" :placeholder="t('pr.filterLabels')" clearable /></div>
          <div class="gm-filter-item"><label>{{ t('pr.since') }}</label><el-date-picker v-model="filters.since" type="date" value-format="YYYY-MM-DD" style="width: 100%" /></div>
          <div class="gm-filter-item"><label>{{ t('pr.sort') }}</label><el-select v-model="filters.sort"><el-option :label="t('pr.sortCreated')" value="created" /><el-option :label="t('pr.sortUpdated')" value="updated" /></el-select></div>
          <div class="gm-filter-item"><label>{{ t('repo.direction') }}</label><el-select v-model="filters.direction"><el-option :label="t('repo.desc')" value="desc" /><el-option :label="t('repo.asc')" value="asc" /></el-select></div>
          <div class="gm-flex-wrap gm-flex"><el-button size="small" @click="resetFilters">{{ t('pr.filterReset') }}</el-button></div>
        </div>
      </div>

      <StateBlock
        :loading="list.loading.value"
        :error="!list.items.value.length ? list.error.value : ''"
        :error-code="!list.items.value.length ? list.errorCode.value : ''"
        :empty="!list.loading.value && !filteredItems.length"
        :empty-text="t('pr.empty')"
        :empty-hint="t('pr.emptyHint')"
        @retry="list.refresh()"
      >
        <template #empty>
          <el-button v-if="canWrite" type="primary" size="small" @click="openCreate">{{ t('pr.create') }}</el-button>
        </template>
        <div class="gm-list">
          <div v-for="item in filteredItems" :key="item.id" class="gm-list-row clickable" role="button" tabindex="0" @click="openPull(item.number)" @keydown.enter="openPull(item.number)">
            <el-checkbox
              v-if="canWrite"
              :model-value="selectedPullNumbers.includes(item.number)"
              style="margin-top: 2px"
              :aria-label="item.title"
              @click.stop
              @change="(value: any) => toggleSelectPull(item.number, !!value)"
            />
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <span class="gm-chip" :class="prStateTag(item.state)">{{ prStateLabel(item.state) }}</span>
                <span v-if="item.draft && item.state === 'open'" class="gm-chip">{{ t('pr.draftTag') }}</span>
                <span style="font-weight: 600; word-break: break-word">{{ item.title }}</span>
                <span class="gm-mono gm-small gm-tertiary">#{{ item.number }}</span>
                <span v-for="label in item.labels" :key="label.name" class="gm-label-chip" :style="labelStyle(label.color)">{{ label.name }}</span>
              </div>
              <div class="gm-detail-meta gm-mt-8">
                <span class="gm-mono">{{ item.sourceBranch }} → {{ item.targetBranch }}</span>
                <span>{{ item.author.login }}</span>
                <span>{{ formatRelative(item.updatedAt, settingsStore.locale) }}</span>
                <span v-if="item.assignees.length"><el-icon><View /></el-icon>{{ item.assignees.map((a) => a.login).join(', ') }}</span>
                <span v-if="item.commentCount"><el-icon><ChatDotRound /></el-icon>{{ item.commentCount }}</span>
              </div>
            </div>
            <span class="gm-chip" :class="mergeableTag(item)">{{ mergeableLabel(item) }}</span>
          </div>
        </div>
        <LoadMore :loading="list.loadingMore.value" :has-more="list.hasMore.value" @load="list.loadMore()" />
      </StateBlock>
    </template>

    <!-- 创建 PR -->
    <el-dialog v-model="createDialog" :title="t('pr.createTitle')" width="720px" :close-on-click-modal="false" top="6vh">
      <el-form label-position="top" @submit.prevent="submitCreate">
        <div class="gm-form-grid">
          <el-form-item :label="t('pr.sourceRepo')"><el-input v-model="createForm.sourceRepo" /></el-form-item>
          <el-form-item :label="t('pr.sourceBranch')" required>
            <el-select v-model="createForm.sourceBranch" filterable allow-create default-first-option style="width: 100%" :placeholder="t('pr.sourceBranchPlaceholder')">
              <el-option v-for="b in sourceBranches" :key="b.name" :label="b.name" :value="b.name" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('pr.targetRepo')"><el-input v-model="createForm.targetRepo" /></el-form-item>
          <el-form-item :label="t('pr.targetBranch')" required>
            <el-select v-model="createForm.targetBranch" filterable allow-create default-first-option style="width: 100%" :placeholder="t('pr.targetBranchPlaceholder')">
              <el-option v-for="b in targetBranches" :key="b.name" :label="b.name" :value="b.name" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item :label="t('pr.titleLabel')" required>
          <el-input v-model="createForm.title" :placeholder="t('pr.titlePlaceholder')" maxlength="200" />
        </el-form-item>
        <el-form-item :label="t('pr.bodyPlaceholder')">
          <el-input v-model="createForm.body" type="textarea" :rows="6" :placeholder="t('pr.bodyPlaceholder')" />
        </el-form-item>
        <div class="gm-form-grid">
          <el-form-item :label="t('pr.labels')"><el-input v-model="createForm.labels" :placeholder="t('pr.createLabelsHint')" /></el-form-item>
          <el-form-item :label="t('pr.assignee')"><el-input v-model="createForm.assignees" :placeholder="t('pr.createAssigneesHint')" /></el-form-item>
          <el-form-item :label="t('pr.tester')"><el-input v-model="createForm.testers" :placeholder="t('pr.createTestersHint')" /></el-form-item>
          <el-form-item :label="t('pr.draft')"><el-switch v-model="createForm.draft" /></el-form-item>
        </div>
        <div class="gm-small gm-tertiary gm-mb-8">{{ t('pr.createHeadBaseHint') }} {{ t('pr.createCrossForkHint') }}</div>
        <el-alert v-if="createError" type="error" :title="createError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="createDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="createSubmitting" native-type="submit">{{ t('common.create') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 合并确认 -->
    <el-dialog v-model="mergeDialog" :title="t('pr.mergeTitle')" width="560px" :close-on-click-modal="false">
      <template v-if="pull">
        <div class="gm-alert-banner danger" style="margin-bottom: 10px">
          <el-icon><Warning /></el-icon>
          <span>{{ t('pr.mergeConfirmText') }}</span>
        </div>
        <dl class="gm-meta-grid" style="margin-bottom: 12px">
          <div><dt>{{ t('pr.source') }} → {{ t('pr.target') }}</dt><dd class="gm-mono gm-small">{{ t('pr.mergeSourceTarget', { source: pull.sourceBranch, target: pull.targetBranch }) }}</dd></div>
          <div><dt>{{ t('pr.mergeCommits') }}</dt><dd>{{ commitsLoaded ? commits.length : '…' }}</dd></div>
          <div><dt>{{ t('pr.mergeFiles') }}</dt><dd>{{ filesLoaded ? files.length : '…' }}</dd></div>
          <div><dt>{{ t('pr.mergeable') }}</dt><dd><span class="gm-chip" :class="mergeableTag(pull)">{{ mergeableLabel(pull) }}</span></dd></div>
        </dl>
        <el-radio-group v-model="mergeForm.method" style="margin-bottom: 10px">
          <el-radio value="merge">{{ t('pr.mergeMerge') }}</el-radio>
          <el-radio value="squash">{{ t('pr.mergeSquash') }}</el-radio>
          <el-radio value="rebase">{{ t('pr.mergeRebase') }}</el-radio>
        </el-radio-group>
        <div class="gm-flex-col" style="gap: 6px; margin-bottom: 10px">
          <el-checkbox v-model="mergeForm.pruneSourceBranch">{{ t('pr.mergePruneSource') }}</el-checkbox>
          <el-checkbox v-model="mergeForm.closeRelatedIssue">{{ t('pr.mergeCloseIssue') }}</el-checkbox>
        </div>
        <el-input v-model="mergeForm.title" :placeholder="t('pr.mergeTitleOptional')" class="gm-mb-8" />
        <el-input v-model="mergeForm.description" type="textarea" :rows="2" :placeholder="t('pr.mergeDescOptional')" />
        <div class="gm-small gm-tertiary gm-mt-8">{{ t('pr.mergeChecksHint') }}</div>
        <el-alert v-if="mergeError" type="error" :title="mergeError" :closable="false" show-icon class="gm-mt-8" />
      </template>
      <template #footer>
        <el-button @click="mergeDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="mergeSubmitting" :disabled="!pull || pull.mergeable === false" @click="submitMerge">{{ t('pr.merge') }}</el-button>
      </template>
    </el-dialog>

    <!-- 行内评论 -->
    <el-dialog v-model="inlineDialog" :title="t('pr.inlineComment')" width="560px">
      <el-form label-position="top" @submit.prevent="submitInline">
        <div class="gm-form-grid">
          <el-form-item :label="t('pr.inlinePath')"><el-input v-model="inlineForm.path" placeholder="src/main.ts" clearable /></el-form-item>
          <el-form-item :label="t('pr.inlinePosition')"><el-input-number v-model="inlineForm.position" :min="1" style="width: 100%" /></el-form-item>
        </div>
        <div class="gm-small gm-tertiary gm-mb-8">{{ t('pr.inlinePositionHint') }} {{ t('pr.inlineHint') }}</div>
        <el-form-item :label="t('pr.comments')" required><el-input v-model="inlineForm.body" type="textarea" :rows="4" :placeholder="t('pr.commentPlaceholder')" /></el-form-item>
        <el-alert v-if="inlineError" type="error" :title="inlineError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="inlineDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="inlineSubmitting" native-type="submit">{{ t('pr.inlineSubmit') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 编辑评论 -->
    <el-dialog v-model="commentEditVisible" :title="t('pr.editComment')" width="600px">
      <el-input v-model="commentEditBody" type="textarea" :rows="6" :placeholder="t('pr.commentPlaceholder')" />
      <template #footer>
        <el-button @click="commentEditVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="submitCommentEdit">{{ t('pr.saveComment') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-pr-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
@media (max-width: 900px) {
  .gm-pr-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
