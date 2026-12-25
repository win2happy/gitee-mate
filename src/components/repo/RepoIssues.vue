<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Plus, ArrowLeft, Edit, Delete, Check, Close, Link, ChatDotRound, Document, CircleCheck, Warning, Setting, Upload, Picture, View } from '@element-plus/icons-vue'
import type { Collaborator, Issue, IssueComment, Label, Milestone, Repo } from '@/shared/types'
import { formatDateTime, formatRelative, isLightColor, normalizeHexColor } from '@/shared/format'
import { cachedFetch, invalidateCache } from '@/storage/cache'
import {
  createIssue,
  createIssueComment,
  createLabel,
  createMilestone,
  deleteIssueComment,
  deleteLabel,
  deleteMilestone,
  fetchCollaborators,
  fetchIssue,
  fetchIssueComments,
  fetchIssues,
  fetchLabels,
  fetchMilestones,
  updateIssue,
  updateIssueComment,
  updateLabel,
  updateMilestone,
} from '@/api/gitee'
import { GiteeApiError, toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { usePagedList } from '@/composables/usePagedList'
import { useFormDraft } from '@/composables/useFormDraft'
import { usePersistentState } from '@/composables/usePersistentState'
import { openExternalUrl } from '@/platform/files'
import MarkdownView from '@/components/common/MarkdownView.vue'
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
const detailNumber = computed(() => String(route.query.number ?? ''))

/** 高级筛选默认收起，只保留一行搜索、状态切换与筛选按钮 */
const showFilters = ref(false)
const defaultIssueFilters = () => ({
  state: 'open',
  labels: [] as string[],
  assignee: '',
  creator: '',
  milestone: '',
  since: '',
  keyword: '',
  sort: 'created',
  direction: 'desc' as 'asc' | 'desc',
})
const filters = reactive(defaultIssueFilters())
usePersistentState(() => `${accountId.value || 'guest'}:issues:${fullName.value}`, filters, defaultIssueFilters)

const activeFilterCount = computed(() => {
  let n = 0
  if (filters.labels.length) n++
  if (filters.assignee.trim()) n++
  if (filters.creator.trim()) n++
  if (filters.milestone) n++
  if (filters.since) n++
  if (filters.sort !== 'created') n++
  if (filters.direction !== 'desc') n++
  return n
})

const labels = ref<Label[]>([])
const milestones = ref<Milestone[]>([])
const collaborators = ref<Collaborator[]>([])
const metaLoading = ref(false)

function ttlMs(): number {
  const minutes = accountStore.currentAccount?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

const list = usePagedList<Issue, typeof filters>({
  accountId: () => accountStore.currentAccountId,
  resource: 'issues',
  repoFullName: () => fullName.value,
  query: () => ({ ...filters }),
  perPage: () => settingsStore.pageSize,
  ttlMs,
  enabled: () => !hasDetail.value,
  fetcher: async ({ accountId: accId, query, page, perPage }) => {
    const result = await fetchIssues(accId, props.owner, props.repoName, {
      state: query.state,
      labels: query.labels.length ? query.labels.join(',') : undefined,
      assignee: query.assignee.trim() || undefined,
      creator: query.creator.trim() || undefined,
      milestone: query.milestone || undefined,
      since: query.since ? new Date(query.since).toISOString() : undefined,
      q: query.keyword.trim() || undefined,
      sort: query.sort,
      direction: query.direction,
      page,
      perPage,
    })
    return { items: result.items, hasMore: result.hasMore, total: result.total }
  },
  watchKey: () =>
    JSON.stringify([
      accountStore.currentAccountId,
      props.owner,
      props.repoName,
      filters.state,
      filters.labels,
      filters.assignee.trim(),
      filters.creator.trim(),
      filters.milestone,
      filters.since,
      filters.keyword.trim(),
      filters.sort,
      filters.direction,
      hasDetail.value,
      settingsStore.pageSize,
    ]),
})

async function loadMeta() {
  if (!accountId.value) return
  metaLoading.value = true
  try {
    const [l, m] = await Promise.allSettled([
      fetchLabels(accountId.value, props.owner, props.repoName),
      fetchMilestones(accountId.value, props.owner, props.repoName, { state: 'all', page: 1, perPage: 50 }),
    ])
    if (l.status === 'fulfilled') labels.value = l.value
    if (m.status === 'fulfilled') milestones.value = m.value.items
    if (!collaborators.value.length) {
      try {
        const c = await fetchCollaborators(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100 })
        collaborators.value = c.items
      } catch {
        // 无权限读取成员时允许手动输入用户名
      }
    }
  } finally {
    metaLoading.value = false
  }
}

/* ---------------- 详情 ---------------- */
const issue = ref<Issue | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailErrorCode = ref('')
const comments = ref<IssueComment[]>([])
const commentsLoading = ref(false)
const commentsPage = ref(1)
const commentsHasMore = ref(false)
const commentsError = ref('')

async function loadDetail(force = false) {
  if (!accountId.value || !detailNumber.value) {
    issue.value = null
    return
  }
  detailLoading.value = true
  detailError.value = ''
  detailErrorCode.value = ''
  try {
    const result = await cachedFetch<Issue>({
      accountId: accountId.value,
      resource: 'issue',
      repoFullName: fullName.value,
      query: { number: detailNumber.value },
      ttlMs: ttlMs(),
      force,
      allowStale: true,
      fetcher: () => fetchIssue(accountId.value, props.owner, props.repoName, detailNumber.value),
    })
    issue.value = result.data
    commentBody.value = ''
    commentDraft.markClean()
    if (commentDraft.restore()) ui.info(t('common.draftRestored'))
    await loadComments(true)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    detailError.value = apiError.message
    detailErrorCode.value = apiError.code
    issue.value = null
  } finally {
    detailLoading.value = false
  }
}

async function loadComments(reset = false) {
  if (!accountId.value || !detailNumber.value) return
  if (reset) {
    commentsPage.value = 1
    comments.value = []
    commentsHasMore.value = false
  }
  commentsLoading.value = true
  commentsError.value = ''
  try {
    const page = reset ? 1 : commentsPage.value + 1
    const result = await fetchIssueComments(accountId.value, props.owner, props.repoName, detailNumber.value, { page, perPage: 30 })
    comments.value = reset ? result.items : [...comments.value, ...result.items]
    commentsHasMore.value = result.hasMore
    if (!reset) commentsPage.value = page
  } catch (err) {
    commentsError.value = toGiteeApiError(err).message
  } finally {
    commentsLoading.value = false
  }
}

function backToList() {
  const query = { ...route.query }
  delete query.number
  query.tab = 'issues'
  void router.push({ path: route.path, query })
}

function openIssue(number: string) {
  void router.push({ path: route.path, query: { ...route.query, tab: 'issues', number } })
}

async function refreshAll(force = true) {
  if (!accountId.value) return
  await Promise.all([
    invalidateCache(accountId.value, { resource: 'issues', repoFullName: fullName.value }),
    invalidateCache(accountId.value, { resource: 'issue', repoFullName: fullName.value }),
    invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value }),
  ])
  if (hasDetail.value) await loadDetail(force)
  else await list.refresh()
}

/* ---------------- 创建 / 编辑 ---------------- */
const editDialog = ref(false)
const editMode = ref<'create' | 'edit'>('create')
const editSubmitting = ref(false)
const editError = ref('')
const issueForm = reactive({
  title: '',
  body: '',
  state: 'open',
  assignee: '',
  milestone: '' as string | number,
  labels: [] as string[],
})
const issueDraft = useFormDraft(
  () => `${accountId.value || 'guest'}:issue:${fullName.value}:${editMode.value}${editMode.value === 'edit' && issue.value ? `:${issue.value.number}` : ''}`,
  issueForm,
)

function openCreate() {
  editMode.value = 'create'
  issueForm.title = ''
  issueForm.body = ''
  issueForm.state = 'open'
  issueForm.assignee = ''
  issueForm.milestone = ''
  issueForm.labels = []
  editError.value = ''
  editDialog.value = true
  issueDraft.markClean()
  if (issueDraft.restore()) ui.info(t('common.draftRestored'))
  void loadMeta()
}

function openEdit() {
  if (!issue.value) return
  editMode.value = 'edit'
  issueForm.title = issue.value.title
  issueForm.body = issue.value.body
  issueForm.state = issue.value.state
  issueForm.assignee = issue.value.assignees[0]?.login ?? ''
  issueForm.milestone = issue.value.milestone?.number ?? ''
  issueForm.labels = issue.value.labels.map((l) => l.name)
  editError.value = ''
  editDialog.value = true
  issueDraft.markClean()
  if (issueDraft.restore()) ui.info(t('common.draftRestored'))
  void loadMeta()
}

async function submitIssue() {
  if (!accountId.value || editSubmitting.value) return
  editError.value = ''
  if (!issueForm.title.trim()) {
    editError.value = t('issue.titleRequired')
    return
  }
  editSubmitting.value = true
  try {
    const payload = {
      title: issueForm.title.trim(),
      body: issueForm.body,
      state: editMode.value === 'edit' ? issueForm.state : undefined,
      assignee: issueForm.assignee.trim() || undefined,
      milestone: issueForm.milestone === '' ? undefined : Number(issueForm.milestone),
      labels: issueForm.labels,
    }
    if (editMode.value === 'create') {
      const created = await createIssue(accountId.value, props.owner, props.repoName, payload)
      ui.success(t('issue.createSuccess'))
      await logStore.logOperation({ module: 'repo', action: 'issue.create', result: 'success', message: `创建 Issue ${fullName.value}#${created.number}：${created.title}`, accountId: accountId.value })
      issueDraft.clear()
      editDialog.value = false
      await invalidateCache(accountId.value, { resource: 'issues', repoFullName: fullName.value })
      await invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value })
      if (created.number) openIssue(String(created.number))
      else await list.refresh()
    } else if (issue.value) {
      await updateIssue(accountId.value, props.owner, props.repoName, issue.value.number, payload)
      ui.success(t('issue.updateSuccess'))
      await logStore.logOperation({ module: 'repo', action: 'issue.update', result: 'success', message: `更新 Issue ${fullName.value}#${issue.value.number}`, accountId: accountId.value })
      issueDraft.clear()
      editDialog.value = false
      await refreshAll(true)
    }
  } catch (err) {
    const apiError = toGiteeApiError(err)
    editError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    editSubmitting.value = false
  }
}

/* ---------------- 状态切换 ---------------- */
const stateBusy = ref(false)
async function toggleState(close: boolean) {
  if (!accountId.value || !issue.value || stateBusy.value) return
  const label = close ? t('issue.closeSuccess') : t('issue.reopenSuccess')
  if (close) {
    try {
      await ElMessageBox.confirm(t('issue.closeConfirm', { number: issue.value.number }), t('issue.close'), {
        type: 'warning',
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
      })
    } catch {
      return
    }
  }
  stateBusy.value = true
  try {
    await updateIssue(accountId.value, props.owner, props.repoName, issue.value.number, { state: close ? 'closed' : 'open' })
    ui.success(label)
    await logStore.logOperation({ module: 'repo', action: close ? 'issue.close' : 'issue.reopen', result: 'success', message: `${close ? '关闭' : '重新打开'} Issue ${fullName.value}#${issue.value.number}`, accountId: accountId.value })
    await refreshAll(true)
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  } finally {
    stateBusy.value = false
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
const commentDraft = useFormDraft(() => `${accountId.value || 'guest'}:issue-comment:${fullName.value}:${detailNumber.value}`, commentDraftState)
const commentSubmitting = ref(false)
const commentError = ref('')
const imageLink = ref('')
const showImageLink = ref(false)
const commentEditVisible = ref(false)
const commentEditTarget = ref<IssueComment | null>(null)
const commentEditBody = ref('')

async function submitComment() {
  if (!accountId.value || !issue.value || commentSubmitting.value) return
  commentError.value = ''
  const body = commentBody.value.trim()
  if (!body) {
    commentError.value = t('issue.commentEmpty')
    return
  }
  commentSubmitting.value = true
  try {
    const created = await createIssueComment(accountId.value, props.owner, props.repoName, issue.value.number, body)
    comments.value = [...comments.value, created]
    commentBody.value = ''
    commentDraft.clear()
    issue.value = { ...issue.value, commentCount: (issue.value.commentCount || 0) + 1 }
    ui.success(t('issue.commentSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'issue.comment.create', result: 'success', message: `评论 Issue ${fullName.value}#${issue.value.number}`, accountId: accountId.value })
  } catch (err) {
    const apiError = toGiteeApiError(err)
    commentError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    commentSubmitting.value = false
  }
}

function attachUnsupported() {
  void ElMessageBox.alert(t('issue.attachUnsupported'), t('issue.attachFile'), { confirmButtonText: t('common.ok'), type: 'info' })
}

function insertImageLink() {
  const url = imageLink.value.trim()
  if (!url) return
  commentBody.value = `${commentBody.value}${commentBody.value ? '\n' : ''}![image](${url})`
  imageLink.value = ''
  showImageLink.value = false
  ui.success(t('issue.insertLinkSuccess'))
}

function openCommentEdit(comment: IssueComment) {
  commentEditTarget.value = comment
  commentEditBody.value = comment.body
  commentEditVisible.value = true
}

async function submitCommentEdit() {
  if (!accountId.value || !commentEditTarget.value) return
  const body = commentEditBody.value.trim()
  if (!body) {
    ui.warn(t('issue.commentEmpty'))
    return
  }
  try {
    const updated = await updateIssueComment(accountId.value, props.owner, props.repoName, commentEditTarget.value.id, body)
    const idx = comments.value.findIndex((c) => c.id === updated.id)
    if (idx >= 0) comments.value[idx] = { ...comments.value[idx], ...updated }
    ui.success(t('issue.commentUpdated'))
    commentEditVisible.value = false
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

async function removeComment(comment: IssueComment) {
  if (!accountId.value) return
  try {
    await ElMessageBox.confirm(t('issue.commentDeleteConfirm'), t('issue.commentDelete'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
  } catch {
    return
  }
  try {
    await deleteIssueComment(accountId.value, props.owner, props.repoName, comment.id)
    comments.value = comments.value.filter((c) => c.id !== comment.id)
    if (issue.value) issue.value = { ...issue.value, commentCount: Math.max(0, (issue.value.commentCount || 1) - 1) }
    ui.success(t('issue.commentDeleted'))
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

function canModifyComment(comment: IssueComment): boolean {
  return props.canWrite && !!currentLogin.value && comment.user.login === currentLogin.value
}

/* ---------------- 标签管理 ---------------- */
const labelsDialog = ref(false)
const labelForm = reactive({ originalName: '', name: '', color: '#1f9d55', description: '' })
const labelEditing = ref(false)
const labelSubmitting = ref(false)
const labelError = ref('')

function openLabels() {
  labelsDialog.value = true
  resetLabelForm()
  void loadMeta()
}

function resetLabelForm() {
  labelEditing.value = false
  labelForm.originalName = ''
  labelForm.name = ''
  labelForm.color = '#1f9d55'
  labelForm.description = ''
  labelError.value = ''
}

function editLabelItem(label: Label) {
  labelEditing.value = true
  labelForm.originalName = label.name
  labelForm.name = label.name
  labelForm.color = normalizeHexColor(label.color)
  labelForm.description = label.description ?? ''
  labelError.value = ''
}

async function submitLabel() {
  if (!accountId.value || labelSubmitting.value) return
  labelError.value = ''
  if (!labelForm.name.trim()) {
    labelError.value = t('issue.labelNameRequired')
    return
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(labelForm.color)) {
    labelError.value = t('issue.labelColorRequired')
    return
  }
  labelSubmitting.value = true
  try {
    if (labelEditing.value) {
      await updateLabel(accountId.value, props.owner, props.repoName, labelForm.originalName, { name: labelForm.name.trim(), color: labelForm.color, description: labelForm.description.trim() || undefined })
      ui.success(t('issue.labelUpdateSuccess'))
    } else {
      await createLabel(accountId.value, props.owner, props.repoName, { name: labelForm.name.trim(), color: labelForm.color, description: labelForm.description.trim() || undefined })
      ui.success(t('issue.labelCreateSuccess'))
    }
    await loadMeta()
    resetLabelForm()
    await invalidateCache(accountId.value, { resource: 'issues', repoFullName: fullName.value })
  } catch (err) {
    labelError.value = toGiteeApiError(err).message
  } finally {
    labelSubmitting.value = false
  }
}

async function removeLabelItem(label: Label) {
  if (!accountId.value) return
  try {
    await ElMessageBox.confirm(t('issue.labelDeleteConfirm', { name: label.name }), t('issue.labelDelete'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
  } catch {
    return
  }
  try {
    await deleteLabel(accountId.value, props.owner, props.repoName, label.name)
    ui.success(t('issue.labelDeleteSuccess'))
    await loadMeta()
    await invalidateCache(accountId.value, { resource: 'issues', repoFullName: fullName.value })
    filters.labels = filters.labels.filter((n) => n !== label.name)
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

/* ---------------- 里程碑管理 ---------------- */
const milestoneDialog = ref(false)
const milestoneForm = reactive({ number: 0, title: '', dueOn: '', state: 'open', description: '' })
const milestoneEditing = ref(false)
const milestoneSubmitting = ref(false)
const milestoneError = ref('')

function openMilestones() {
  milestoneDialog.value = true
  resetMilestoneForm()
  void loadMeta()
}

function resetMilestoneForm() {
  milestoneEditing.value = false
  milestoneForm.number = 0
  milestoneForm.title = ''
  milestoneForm.dueOn = ''
  milestoneForm.state = 'open'
  milestoneForm.description = ''
  milestoneError.value = ''
}

function editMilestoneItem(m: Milestone) {
  milestoneEditing.value = true
  milestoneForm.number = m.number
  milestoneForm.title = m.title
  milestoneForm.dueOn = m.dueOn ? m.dueOn.slice(0, 10) : ''
  milestoneForm.state = m.state || 'open'
  milestoneForm.description = m.description ?? ''
  milestoneError.value = ''
}

async function submitMilestone() {
  if (!accountId.value || milestoneSubmitting.value) return
  milestoneError.value = ''
  if (!milestoneForm.title.trim()) {
    milestoneError.value = t('issue.milestoneTitleRequired')
    return
  }
  if (!milestoneForm.dueOn) {
    milestoneError.value = t('issue.milestoneDueRequired')
    return
  }
  milestoneSubmitting.value = true
  try {
    if (milestoneEditing.value) {
      await updateMilestone(accountId.value, props.owner, props.repoName, milestoneForm.number, {
        title: milestoneForm.title.trim(),
        dueOn: milestoneForm.dueOn,
        state: milestoneForm.state,
        description: milestoneForm.description.trim() || undefined,
      })
      ui.success(t('issue.milestoneUpdateSuccess'))
    } else {
      await createMilestone(accountId.value, props.owner, props.repoName, {
        title: milestoneForm.title.trim(),
        dueOn: milestoneForm.dueOn,
        state: milestoneForm.state,
        description: milestoneForm.description.trim() || undefined,
      })
      ui.success(t('issue.milestoneCreateSuccess'))
    }
    await loadMeta()
    resetMilestoneForm()
  } catch (err) {
    milestoneError.value = toGiteeApiError(err).message
  } finally {
    milestoneSubmitting.value = false
  }
}

async function removeMilestoneItem(m: Milestone) {
  if (!accountId.value) return
  try {
    await ElMessageBox.confirm(t('issue.milestoneDeleteConfirm', { title: m.title }), t('issue.milestoneDelete'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
  } catch {
    return
  }
  try {
    await deleteMilestone(accountId.value, props.owner, props.repoName, m.number)
    ui.success(t('issue.milestoneDeleteSuccess'))
    await loadMeta()
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

/* ---------------- 展示辅助 ---------------- */
function stateLabel(state: string): string {
  if (state === 'open') return t('issue.stateOpen')
  if (state === 'progressing') return t('issue.stateProgressing')
  if (state === 'closed') return t('issue.stateClosed')
  if (state === 'rejected') return t('issue.stateRejected')
  return state
}
function stateTag(state: string): 'success' | 'primary' | 'info' | 'danger' {
  if (state === 'open') return 'success'
  if (state === 'progressing') return 'primary'
  if (state === 'closed') return 'info'
  if (state === 'rejected') return 'danger'
  return 'info'
}
function labelStyle(label: Label) {
  const bg = normalizeHexColor(label.color)
  return { background: bg, color: isLightColor(bg) ? '#1f2329' : '#ffffff' }
}
function resetFilters() {
  filters.state = 'open'
  filters.labels = []
  filters.assignee = ''
  filters.creator = ''
  filters.milestone = ''
  filters.since = ''
  filters.keyword = ''
  filters.sort = 'created'
  filters.direction = 'desc'
}

/* ---------------- 批量操作 ---------------- */
const selectedIssueNumbers = ref<string[]>([])
const batchBusy = ref(false)
const allIssuesSelected = computed(() => list.items.value.length > 0 && list.items.value.every((item) => selectedIssueNumbers.value.includes(item.number)))
const someIssuesSelected = computed(() => selectedIssueNumbers.value.length > 0 && !allIssuesSelected.value)

function toggleSelectIssue(number: string, checked: boolean) {
  if (checked) {
    if (!selectedIssueNumbers.value.includes(number)) selectedIssueNumbers.value = [...selectedIssueNumbers.value, number]
  } else {
    selectedIssueNumbers.value = selectedIssueNumbers.value.filter((n) => n !== number)
  }
}

function toggleSelectAllIssues(checked: boolean) {
  selectedIssueNumbers.value = checked ? list.items.value.map((item) => item.number) : []
}

function clearIssueSelection() {
  selectedIssueNumbers.value = []
}

async function batchUpdateIssueState(close: boolean) {
  if (!accountId.value || !selectedIssueNumbers.value.length || batchBusy.value) return
  const count = selectedIssueNumbers.value.length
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
  for (const number of [...selectedIssueNumbers.value]) {
    try {
      await updateIssue(accountId.value, props.owner, props.repoName, number, { state: close ? 'closed' : 'open' })
      success++
    } catch {
      failed++
    }
  }
  if (failed) ui.warn(t('common.batchSuccess', { success, failed }))
  else ui.success(t('common.batchSuccess', { success, failed }))
  await logStore.logOperation({
    module: 'repo',
    action: close ? 'issue.batch.close' : 'issue.batch.reopen',
    result: failed ? 'failed' : 'success',
    message: `${close ? '批量关闭' : '批量重新打开'} Issue ${success} 项，失败 ${failed} 项（${fullName.value}）`,
    accountId: accountId.value,
  })
  clearIssueSelection()
  batchBusy.value = false
  await refreshAll(true)
}

watch(
  () => [accountStore.currentAccountId, props.owner, props.repoName, filters.state] as const,
  () => clearIssueSelection(),
)
function openLinkedPr() {
  const pr = issue.value?.pullRequest
  if (!pr) return
  if (pr.number) void router.push({ path: route.path, query: { ...route.query, tab: 'pulls', number: String(pr.number) } })
  else if (pr.htmlUrl) void openExternalUrl(pr.htmlUrl)
}
function watchIssueInfo() {
  void ElMessageBox.alert(t('issue.watchUnsupported'), t('issue.watch'), { confirmButtonText: t('common.ok'), type: 'info' })
}
function toggleLabelFilter(name: string) {
  filters.labels = filters.labels.includes(name) ? filters.labels.filter((n) => n !== name) : [...filters.labels, name]
}

watch(
  () => detailNumber.value,
  (value) => {
    if (value) void loadDetail(false)
  },
)

watch(
  () => [props.owner, props.repoName, accountStore.currentAccountId] as const,
  () => {
    void loadMeta()
    if (hasDetail.value) void loadDetail(false)
  },
)

onMounted(() => {
  void loadMeta()
  if (hasDetail.value) void loadDetail(false)
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; min-width: 0">
    <!-- 详情 -->
    <template v-if="hasDetail">
      <div class="gm-card">
        <div class="gm-flex-wrap gm-flex">
          <el-button size="small" @click="backToList"><el-icon><ArrowLeft /></el-icon><span>{{ t('issue.back') }}</span></el-button>
          <span class="gm-grow" />
          <el-button size="small" :loading="detailLoading" @click="refreshAll(true)"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
          <el-button v-if="issue" size="small" @click="openExternalUrl(issue.htmlUrl)"><el-icon><Link /></el-icon><span>{{ t('issue.openInGitee') }}</span></el-button>
        </div>
      </div>

      <StateBlock :loading="detailLoading && !issue" :error="!issue ? detailError : ''" :error-code="detailErrorCode" @retry="loadDetail(true)">
        <template v-if="issue">
          <div v-if="detailError" class="gm-alert-banner" role="status">{{ t('common.staleCache') }}</div>
          <div class="gm-detail-header">
            <div class="gm-detail-title-row">
              <span class="gm-chip" :class="stateTag(issue.state)">{{ issue.stateTitle || stateLabel(issue.state) }}</span>
              <h2 class="gm-detail-title gm-break">#{{ issue.number }} {{ issue.title }}</h2>
            </div>
            <div class="gm-detail-meta">
              <span><img v-if="issue.author.avatarUrl" :src="issue.author.avatarUrl" class="gm-avatar" style="width: 20px; height: 20px" alt="" referrerpolicy="no-referrer" />{{ issue.author.login }}</span>
              <span>{{ t('issue.created') }} {{ formatDateTime(issue.createdAt, settingsStore.locale) }}</span>
              <span>{{ t('common.updatedAt') }} {{ formatRelative(issue.updatedAt, settingsStore.locale) }}</span>
              <span v-if="issue.commentCount">{{ t('issue.commentCount', { count: issue.commentCount }) }}</span>
              <span v-if="issue.issueType">{{ t('issue.issueType') }}：{{ issue.issueType }}</span>
            </div>
            <div class="gm-flex-wrap gm-flex">
              <el-button v-if="canWrite" size="small" @click="openEdit"><el-icon><Edit /></el-icon><span>{{ t('issue.editIssue') }}</span></el-button>
              <el-button v-if="canWrite && issue.state === 'closed'" size="small" type="primary" :loading="stateBusy" @click="toggleState(false)"><el-icon><Refresh /></el-icon><span>{{ t('issue.reopen') }}</span></el-button>
              <el-button v-else-if="canWrite" size="small" type="warning" plain :loading="stateBusy" @click="toggleState(true)"><el-icon><CircleCheck /></el-icon><span>{{ t('issue.close') }}</span></el-button>
              <el-button size="small" @click="watchIssueInfo">{{ t('issue.watch') }}</el-button>
            </div>
          </div>

          <div class="gm-issue-grid">
            <div class="gm-flex-col" style="gap: 14px; min-width: 0">
              <div class="gm-card" style="min-width: 0">
                <MarkdownView :source="issue.body" :empty-text="t('common.noData')" />
              </div>

              <div class="gm-card">
                <div class="gm-card-title">
                  <span><el-icon><ChatDotRound /></el-icon> {{ t('issue.commentsTitle', { count: comments.length }) }}</span>
                  <el-button v-if="commentsHasMore" size="small" text :loading="commentsLoading" @click="loadComments(false)">{{ t('common.loadMore') }}</el-button>
                </div>
                <div v-if="commentsLoading && !comments.length" class="gm-small gm-muted">{{ t('common.loading') }}</div>
                <div v-else-if="!comments.length" class="gm-small gm-muted">{{ t('issue.noComments') }}</div>
                <div v-else class="gm-list" style="gap: 10px">
                  <div v-for="comment in comments" :key="comment.id" class="gm-list-row" style="flex-direction: column; align-items: stretch; gap: 6px">
                    <div class="gm-flex-between">
                      <div class="gm-flex" style="gap: 6px">
                        <img v-if="comment.user.avatarUrl" :src="comment.user.avatarUrl" class="gm-avatar" style="width: 22px; height: 22px" alt="" referrerpolicy="no-referrer" />
                        <span style="font-weight: 600">{{ comment.user.login }}</span>
                        <span class="gm-small gm-tertiary">{{ formatRelative(comment.createdAt, settingsStore.locale) }}</span>
                      </div>
                      <div v-if="canModifyComment(comment)" class="gm-flex">
                        <el-button size="small" text @click="openCommentEdit(comment)"><el-icon><Edit /></el-icon></el-button>
                        <el-button size="small" text type="danger" @click="removeComment(comment)"><el-icon><Delete /></el-icon></el-button>
                      </div>
                    </div>
                    <MarkdownView :source="comment.body" />
                  </div>
                </div>
                <div v-if="commentsError" class="gm-small" style="color: var(--gm-danger)">{{ commentsError }}</div>
              </div>

              <div class="gm-card">
                <div class="gm-card-title">{{ t('issue.commentOnIssue') }}</div>
                <el-input v-model="commentBody" type="textarea" :rows="4" :placeholder="t('issue.commentPlaceholder')" maxlength="65535" />
                <div v-if="showImageLink" class="gm-flex gm-mt-8">
                  <el-input v-model="imageLink" :placeholder="t('issue.imageUrlPlaceholder')" clearable />
                  <el-button type="primary" size="small" @click="insertImageLink">{{ t('issue.insert') }}</el-button>
                  <el-button size="small" @click="showImageLink = false">{{ t('common.cancel') }}</el-button>
                </div>
                <el-alert v-if="commentError" type="error" :title="commentError" :closable="false" show-icon class="gm-mt-8" />
                <div class="gm-flex-wrap gm-flex gm-mt-8">
                  <el-button type="primary" :loading="commentSubmitting" :disabled="!canWrite" @click="submitComment">{{ t('issue.commentSubmit') }}</el-button>
                  <el-button size="small" @click="attachUnsupported"><el-icon><Upload /></el-icon><span>{{ t('issue.attachFile') }}</span></el-button>
                  <el-button size="small" @click="showImageLink = !showImageLink"><el-icon><Picture /></el-icon><span>{{ t('issue.insertImageLink') }}</span></el-button>
                  <span class="gm-small gm-tertiary">{{ t('issue.markdownHint') }}</span>
                </div>
                <div v-if="!canWrite" class="gm-small gm-tertiary gm-mt-8">{{ t('issue.actionNeedPermissions') }}</div>
              </div>
            </div>

            <div class="gm-flex-col" style="gap: 14px; min-width: 0">
              <div class="gm-card">
                <div class="gm-card-title">
                  <span>{{ t('issue.labels') }}</span>
                  <el-button v-if="canWrite" size="small" text @click="openLabels">{{ t('issue.labelsManage') }}</el-button>
                </div>
                <div v-if="issue.labels.length" class="gm-flex-wrap gm-flex" style="gap: 4px">
                  <button v-for="label in issue.labels" :key="label.name" class="gm-label-chip" :style="labelStyle(label)" :title="label.description" @click="toggleLabelFilter(label.name)">{{ label.name }}</button>
                </div>
                <div v-else class="gm-small gm-muted">{{ t('issue.noLabel') }}</div>
              </div>
              <div class="gm-card">
                <dl class="gm-meta-grid">
                  <div><dt>{{ t('issue.assignee') }}</dt><dd>
                    <div v-if="issue.assignees.length" class="gm-flex-col" style="gap: 4px">
                      <span v-for="a in issue.assignees" :key="a.login" class="gm-flex"><img v-if="a.avatarUrl" :src="a.avatarUrl" class="gm-avatar" style="width: 18px; height: 18px" alt="" referrerpolicy="no-referrer" />{{ a.login }}</span>
                    </div>
                    <span v-else class="gm-muted">{{ t('issue.noAssignee') }}</span>
                  </dd></div>
                  <div><dt>{{ t('issue.creator') }}</dt><dd>{{ issue.author.login }}</dd></div>
                  <div><dt>{{ t('issue.milestone') }}</dt><dd>
                    <template v-if="issue.milestone">{{ issue.milestone.title }}<span v-if="issue.milestone.dueOn" class="gm-small gm-muted"> · {{ t('issue.dueOn', { date: issue.milestone.dueOn.slice(0, 10) }) }}</span></template>
                    <span v-else class="gm-muted">{{ t('issue.noMilestone') }}</span>
                    <el-button v-if="canWrite" text size="small" @click="openMilestones">{{ t('issue.milestonesManage') }}</el-button>
                  </dd></div>
                  <div><dt>{{ t('issue.number') }}</dt><dd class="gm-mono">{{ issue.number }}</dd></div>
                  <div v-if="issue.closedAt"><dt>{{ t('issue.closedAt') }}</dt><dd>{{ formatDateTime(issue.closedAt, settingsStore.locale) }}</dd></div>
                </dl>
              </div>
              <div v-if="issue.pullRequest" class="gm-card">
                <div class="gm-card-title">{{ t('issue.linkedPrs') }}</div>
                <el-button size="small" type="primary" plain @click="openLinkedPr">{{ t('issue.goPull') }}</el-button>
              </div>
            </div>
          </div>
        </template>
      </StateBlock>
    </template>

    <!-- 列表 -->
    <template v-else>
      <div class="gm-card">
        <div class="gm-toolbar">
          <el-checkbox
            v-if="canWrite && list.items.value.length"
            :model-value="allIssuesSelected"
            :indeterminate="someIssuesSelected"
            @change="(value: any) => toggleSelectAllIssues(!!value)"
          >
            {{ t('common.selectAll') }}
          </el-checkbox>
          <el-input v-model="filters.keyword" :placeholder="t('issue.qPlaceholder')" clearable style="max-width: 280px; flex: 1; min-width: 180px">
            <template #prefix><el-icon><Document /></el-icon></template>
          </el-input>
          <el-radio-group v-model="filters.state" size="small">
            <el-radio-button value="open">{{ t('issue.stateOpen') }}</el-radio-button>
            <el-radio-button value="progressing">{{ t('issue.stateProgressing') }}</el-radio-button>
            <el-radio-button value="closed">{{ t('issue.stateClosed') }}</el-radio-button>
            <el-radio-button value="rejected">{{ t('issue.stateRejected') }}</el-radio-button>
            <el-radio-button value="all">{{ t('issue.stateAll') }}</el-radio-button>
          </el-radio-group>
          <span class="gm-toolbar-spacer" />
          <el-button size="small" :loading="list.refreshing.value" @click="list.refresh()"><el-icon><Refresh /></el-icon><span>{{ t('issue.refresh') }}</span></el-button>
          <FilterToggle :expanded="showFilters" :count="activeFilterCount" @toggle="showFilters = !showFilters" />
          <el-button v-if="canWrite" size="small" type="primary" @click="openCreate"><el-icon><Plus /></el-icon><span>{{ t('issue.create') }}</span></el-button>
        </div>
        <div v-if="canWrite && selectedIssueNumbers.length" class="gm-alert-banner info gm-mt-8" style="justify-content: space-between" role="status">
          <span>{{ t('common.selectedCount', { count: selectedIssueNumbers.length }) }}</span>
          <div class="gm-flex-wrap gm-flex" style="gap: 6px">
            <el-button size="small" type="warning" plain :loading="batchBusy" @click="batchUpdateIssueState(true)">{{ t('common.batchClose') }}</el-button>
            <el-button size="small" type="primary" plain :loading="batchBusy" @click="batchUpdateIssueState(false)">{{ t('common.batchReopen') }}</el-button>
            <el-button size="small" text @click="clearIssueSelection">{{ t('common.clearSelection') }}</el-button>
          </div>
        </div>
        <div v-show="showFilters" class="gm-filters" style="margin-top: 12px">
          <div class="gm-filter-item">
            <label>{{ t('issue.labels') }}</label>
            <el-select v-model="filters.labels" multiple collapse-tags collapse-tags-tooltip clearable :placeholder="t('issue.selectLabelPlaceholder')">
              <el-option v-for="label in labels" :key="label.name" :label="label.name" :value="label.name" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('issue.assignee') }}</label>
            <el-select v-model="filters.assignee" filterable allow-create clearable :placeholder="t('issue.assigneePlaceholder')">
              <el-option v-for="c in collaborators" :key="c.login" :label="c.login" :value="c.login" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('issue.creator') }}</label>
            <el-input v-model="filters.creator" :placeholder="t('issue.creatorPlaceholder')" clearable />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('issue.milestone') }}</label>
            <el-select v-model="filters.milestone" clearable :placeholder="t('issue.allMilestones')">
              <el-option :label="t('issue.allMilestones')" value="" />
              <el-option v-for="m in milestones" :key="m.number" :label="m.title" :value="String(m.number)" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('issue.since') }}</label>
            <el-date-picker v-model="filters.since" type="date" value-format="YYYY-MM-DD" :placeholder="t('issue.since')" style="width: 100%" />
          </div>
          <div class="gm-filter-item">
            <label>{{ t('issue.sort') }}</label>
            <el-select v-model="filters.sort">
              <el-option :label="t('issue.sortCreated')" value="created" />
              <el-option :label="t('issue.sortUpdated')" value="updated" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('repo.direction') }}</label>
            <el-select v-model="filters.direction">
              <el-option :label="t('repo.desc')" value="desc" />
              <el-option :label="t('repo.asc')" value="asc" />
            </el-select>
          </div>
          <div class="gm-flex-wrap gm-flex">
            <el-button size="small" @click="resetFilters">{{ t('issue.clearFilters') }}</el-button>
            <el-button v-if="canWrite" size="small" @click="openLabels"><el-icon><Setting /></el-icon><span>{{ t('issue.labelsManage') }}</span></el-button>
            <el-button v-if="canWrite" size="small" @click="openMilestones">{{ t('issue.milestonesManage') }}</el-button>
          </div>
        </div>
      </div>

      <div v-if="list.stale.value && list.error.value" class="gm-alert-banner" role="status">{{ t('common.staleCache') }}<el-button text size="small" @click="list.refresh()">{{ t('common.retry') }}</el-button></div>
      <div v-else-if="list.fromCache.value && !list.loading.value && list.cachedAt.value" class="gm-small gm-tertiary">{{ t('common.cachedAt', { time: formatDateTime(list.cachedAt.value, settingsStore.locale) }) }}</div>

      <StateBlock
        :loading="list.loading.value"
        :error="!list.items.value.length ? list.error.value : ''"
        :error-code="!list.items.value.length ? list.errorCode.value : ''"
        :empty="!list.loading.value && !list.items.value.length"
        :empty-text="t('issue.noIssues')"
        :empty-hint="t('issue.noIssuesHint')"
        @retry="list.refresh()"
      >
        <template #empty>
          <el-button v-if="canWrite" type="primary" size="small" @click="openCreate">{{ t('issue.create') }}</el-button>
        </template>
        <div class="gm-list">
          <div v-for="item in list.items.value" :key="item.id" class="gm-list-row clickable" role="button" tabindex="0" @click="openIssue(item.number)" @keydown.enter="openIssue(item.number)">
            <el-checkbox
              v-if="canWrite"
              :model-value="selectedIssueNumbers.includes(item.number)"
              style="margin-top: 2px"
              :aria-label="item.title"
              @click.stop
              @change="(value: any) => toggleSelectIssue(item.number, !!value)"
            />
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <span class="gm-chip" :class="stateTag(item.state)">{{ item.stateTitle || stateLabel(item.state) }}</span>
                <span style="font-weight: 600; word-break: break-word">{{ item.title }}</span>
                <span v-for="label in item.labels" :key="label.name" class="gm-label-chip" :style="labelStyle(label)">{{ label.name }}</span>
              </div>
              <div class="gm-detail-meta gm-mt-8">
                <span class="gm-mono gm-small">#{{ item.number }}</span>
                <span>{{ item.author.login }}</span>
                <span>{{ formatRelative(item.updatedAt, settingsStore.locale) }}</span>
                <span v-if="item.commentCount"><el-icon><ChatDotRound /></el-icon>{{ item.commentCount }}</span>
                <span v-if="item.assignees.length"><el-icon><View /></el-icon>{{ item.assignees.map((a) => a.login).join(', ') }}</span>
                <span v-if="item.milestone"><el-icon><Warning /></el-icon>{{ item.milestone.title }}</span>
              </div>
            </div>
          </div>
        </div>
        <LoadMore :loading="list.loadingMore.value" :has-more="list.hasMore.value" @load="list.loadMore()" />
      </StateBlock>
    </template>

    <!-- 新建/编辑弹窗 -->
    <el-dialog v-model="editDialog" :title="editMode === 'create' ? t('issue.createTitle') : t('issue.editTitle')" width="720px" :close-on-click-modal="false" top="6vh">
      <el-form label-position="top" @submit.prevent="submitIssue">
        <el-form-item :label="t('issue.title')" required>
          <el-input v-model="issueForm.title" :placeholder="t('issue.titlePlaceholder')" maxlength="200" />
        </el-form-item>
        <el-form-item :label="t('issue.body')">
          <el-input v-model="issueForm.body" type="textarea" :rows="8" :placeholder="t('issue.bodyPlaceholder')" />
        </el-form-item>
        <div class="gm-form-grid">
          <el-form-item :label="t('issue.labels')">
            <el-select v-model="issueForm.labels" multiple filterable allow-create default-first-option style="width: 100%" :placeholder="t('issue.labelSelectHint')">
              <el-option v-for="label in labels" :key="label.name" :label="label.name" :value="label.name" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('issue.assignee')">
            <el-select v-model="issueForm.assignee" filterable allow-create clearable style="width: 100%" :placeholder="t('issue.selectAssignee')">
              <el-option v-for="c in collaborators" :key="c.login" :label="c.login" :value="c.login" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('issue.milestone')">
            <el-select v-model="issueForm.milestone" clearable style="width: 100%" :placeholder="t('issue.noMilestone')">
              <el-option v-for="m in milestones" :key="m.number" :label="m.title" :value="m.number" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="editMode === 'edit'" :label="t('issue.state')">
            <el-select v-model="issueForm.state" style="width: 100%">
              <el-option :label="t('issue.stateOpen')" value="open" />
              <el-option :label="t('issue.stateProgressing')" value="progressing" />
              <el-option :label="t('issue.stateClosed')" value="closed" />
              <el-option :label="t('issue.stateRejected')" value="rejected" />
            </el-select>
          </el-form-item>
        </div>
        <el-alert v-if="editError" type="error" :title="editError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="editDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="editSubmitting" native-type="submit">{{ editMode === 'create' ? t('issue.create') : t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 评论编辑 -->
    <el-dialog v-model="commentEditVisible" :title="t('issue.commentUpdate')" width="600px">
      <el-input v-model="commentEditBody" type="textarea" :rows="6" :placeholder="t('issue.commentEditPlaceholder')" />
      <template #footer>
        <el-button @click="commentEditVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="submitCommentEdit">{{ t('common.save') }}</el-button>
      </template>
    </el-dialog>

    <!-- 标签管理 -->
    <el-dialog v-model="labelsDialog" :title="t('issue.labelsManage')" width="620px">
      <div class="gm-form-grid">
        <el-form-item :label="t('issue.labelTitle')" required><el-input v-model="labelForm.name" maxlength="60" /></el-form-item>
        <el-form-item :label="t('issue.labelColor')" required>
          <div class="gm-flex">
            <el-color-picker v-model="labelForm.color" />
            <el-input v-model="labelForm.color" maxlength="7" />
          </div>
        </el-form-item>
      </div>
      <el-form-item :label="t('issue.labelDescription')"><el-input v-model="labelForm.description" maxlength="120" /></el-form-item>
      <el-alert v-if="labelError" type="error" :title="labelError" :closable="false" show-icon class="gm-mb-8" />
      <div class="gm-flex gm-mb-12">
        <el-button type="primary" :loading="labelSubmitting" @click="submitLabel">{{ labelEditing ? t('common.save') : t('issue.labelCreate') }}</el-button>
        <el-button v-if="labelEditing" @click="resetLabelForm">{{ t('common.cancel') }}</el-button>
        <span class="gm-small gm-tertiary">{{ t('issue.actionNeedPermissions') }}</span>
      </div>
      <div v-if="!labels.length" class="gm-empty">{{ t('issue.labelsEmpty') }}</div>
      <div v-else class="gm-list" style="gap: 6px; max-height: 320px; overflow-y: auto">
        <div v-for="label in labels" :key="label.name" class="gm-list-row" style="padding: 6px 10px; align-items: center">
          <span class="gm-label-chip" :style="labelStyle(label)">{{ label.name }}</span>
          <span class="gm-grow gm-small gm-muted gm-ellipsis">{{ label.description || label.color }}</span>
          <el-button size="small" text @click="editLabelItem(label)"><el-icon><Edit /></el-icon></el-button>
          <el-button size="small" text type="danger" @click="removeLabelItem(label)"><el-icon><Delete /></el-icon></el-button>
        </div>
      </div>
    </el-dialog>

    <!-- 里程碑管理 -->
    <el-dialog v-model="milestoneDialog" :title="t('issue.milestonesManage')" width="660px">
      <div class="gm-form-grid">
        <el-form-item :label="t('issue.milestoneTitle')" required><el-input v-model="milestoneForm.title" maxlength="80" /></el-form-item>
        <el-form-item :label="t('issue.milestoneDueOn')" required>
          <el-date-picker v-model="milestoneForm.dueOn" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
        </el-form-item>
        <el-form-item :label="t('issue.milestoneState')">
          <el-select v-model="milestoneForm.state" style="width: 100%">
            <el-option :label="t('issue.milestoneOpen')" value="open" />
            <el-option :label="t('issue.milestoneClosed')" value="closed" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('issue.milestoneDescription')"><el-input v-model="milestoneForm.description" /></el-form-item>
      </div>
      <el-alert v-if="milestoneError" type="error" :title="milestoneError" :closable="false" show-icon class="gm-mb-8" />
      <div class="gm-flex gm-mb-12">
        <el-button type="primary" :loading="milestoneSubmitting" @click="submitMilestone">{{ milestoneEditing ? t('common.save') : t('issue.milestoneCreate') }}</el-button>
        <el-button v-if="milestoneEditing" @click="resetMilestoneForm">{{ t('common.cancel') }}</el-button>
      </div>
      <div v-if="!milestones.length" class="gm-empty">{{ t('issue.milestoneEmpty') }}</div>
      <div v-else class="gm-list" style="gap: 6px; max-height: 320px; overflow-y: auto">
        <div v-for="m in milestones" :key="m.number" class="gm-list-row" style="padding: 6px 10px; align-items: center">
          <div class="gm-grow">
            <div style="font-weight: 500">{{ m.title }} <span class="gm-chip" :class="m.state === 'closed' ? 'info' : 'success'">{{ m.state === 'closed' ? t('issue.milestoneClosed') : t('issue.milestoneOpen') }}</span></div>
            <div class="gm-small gm-tertiary">{{ t('issue.milestoneDue') }} {{ m.dueOn ? m.dueOn.slice(0, 10) : '—' }}<template v-if="m.openIssues !== undefined"> · {{ m.openIssues }} / {{ m.closedIssues ?? 0 }}</template></div>
          </div>
          <el-button size="small" text @click="editMilestoneItem(m)"><el-icon><Edit /></el-icon></el-button>
          <el-button size="small" text type="danger" @click="removeMilestoneItem(m)"><el-icon><Delete /></el-icon></el-button>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-issue-grid {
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
  .gm-issue-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
