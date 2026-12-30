<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, FolderOpened, ArrowDown, ArrowUp, Plus, Delete, Switch, View, Warning, Connection, Clock, Files, FolderAdd, Edit, ArrowRight, Document, Close, Download, Upload, Search, PriceTag, Hide, Operation, CircleCheck } from '@element-plus/icons-vue'
import type { GitFileStatus } from '@/shared/types'
import { formatRelative, shortSha } from '@/shared/format'
import { useLocalGitStore } from '@/stores/localGit'
import { useGitFileGroupsStore } from '@/stores/gitFileGroups'
import type { GitFileGroup } from '@/stores/gitFileGroups'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { isDesktop } from '@/platform/types'
import { openLocalPath, revealLocalPath } from '@/platform/git'
import DiffView from '@/components/common/DiffView.vue'
import HunkDiffView from '@/components/git/HunkDiffView.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import LocalFilePreviewDialog from '@/components/git/LocalFilePreviewDialog.vue'

const props = defineProps<{ repoId: string }>()

const { t } = useI18n()
const git = useLocalGitStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()

const desktop = isDesktop()
const repo = computed(() => git.localRepos.find((r) => r.id === props.repoId) || null)
const ws = computed(() => git.workspaces[props.repoId] || null)

type Section = 'changes' | 'stash' | 'branches' | 'history' | 'diff' | 'advanced'
const section = ref<Section>('changes')
const selectedPaths = ref<string[]>([])
const commitMessage = ref('')
const currentDiffMode = ref<'worktree' | 'staged' | 'commit' | 'stash' | 'compare'>('worktree')
const currentDiffSha = ref('')
const currentDiffFile = ref('')
const currentStashRef = ref('')
const currentCompareBase = ref('')
const currentCompareHead = ref('')
const compareBase = ref('')
const compareHead = ref('')
const showGraph = ref(false)
const stashDialog = ref(false)
const stashForm = reactive({ message: '' })
const stashSelection = ref<string[]>([])
const expandedStashRef = ref('')
const amendMode = ref(false)
const commitOptions = reactive({ noVerify: false, allowEmpty: false, signoff: false })
const historyFilters = reactive({ path: '', author: '', keyword: '' })

const deleteBranchDialog = ref(false)
const deleteBranchTarget = ref('')
const deleteBranchForce = ref(false)
const remoteDialog = ref(false)
const remoteForm = reactive({ name: '', url: '' })
const remoteAddDialog = ref(false)
const remoteAddForm = reactive({ name: '', url: '' })
const tagDialog = ref(false)
const tagForm = reactive({ name: '', ref: '', message: '' })
const ignoreDialog = ref(false)
const ignoreTarget = ref('')
const ignoreForm = reactive({ directory: false, local: false })
const ignoredDialog = ref(false)
const blameDialog = ref(false)
const blameTarget = reactive({ sha: '', file: '' })

const EMPTY_GROUPS: GitFileGroup[] = []

const files = computed<GitFileStatus[]>(() => ws.value?.status?.files ?? [])
const stagedFiles = computed(() => files.value.filter((f) => f.staged))
const unstagedFiles = computed(() => files.value.filter((f) => !f.staged && !f.untracked && !f.conflicted))
const untrackedFiles = computed(() => files.value.filter((f) => f.untracked))
const conflictedFiles = computed(() => files.value.filter((f) => f.conflicted))

/* 文件分组：仅本地整理，不改变 Git 状态 */
const groupsStore = useGitFileGroupsStore()
const repoGroups = computed<GitFileGroup[]>(() => groupsStore.repos[props.repoId]?.groups ?? EMPTY_GROUPS)
const groupAssignments = computed<Record<string, string>>(() => groupsStore.repos[props.repoId]?.assignments ?? {})

function groupOf(file: GitFileStatus): string {
  const gid = groupAssignments.value[file.path]
  return gid && repoGroups.value.some((group) => group.id === gid) ? gid : ''
}

const groupedFiles = computed(() => {
  const map = new Map<string, GitFileStatus[]>()
  for (const group of repoGroups.value) map.set(group.id, [])
  for (const file of files.value) {
    const gid = groupOf(file)
    if (gid) map.get(gid)!.push(file)
  }
  return map
})

const ungroupedFiles = computed(() => files.value.filter((f) => !groupOf(f)))
const selectedGroupedFiles = computed(() =>
  selectedPaths.value.filter((filePath) => {
    const gid = groupAssignments.value[filePath]
    return !!gid && repoGroups.value.some((group) => group.id === gid)
  }),
)
const ungroupedStaged = computed(() => ungroupedFiles.value.filter((f) => f.staged))
const ungroupedUnstaged = computed(() => ungroupedFiles.value.filter((f) => !f.staged && !f.untracked && !f.conflicted))
const ungroupedUntracked = computed(() => ungroupedFiles.value.filter((f) => f.untracked))
const ungroupedConflicted = computed(() => ungroupedFiles.value.filter((f) => f.conflicted))

const collapsedGroups = reactive<Record<string, boolean>>({})
const contentVisible = ref(false)
const contentPath = ref('')

const status = computed(() => ws.value?.status)
const branches = computed(() => ws.value?.branches ?? [])
const commits = computed(() => ws.value?.commits ?? [])
/** 未推送到远端的提交数量：有 upstream 时取 ahead；无 upstream 时按历史标记统计 */
const unpushedCount = computed(() => {
  const current = status.value
  if (!current) return 0
  if (current.upstream) return Math.max(0, current.ahead || 0)
  return commits.value.filter((commit) => commit.pushed === false).length
})
const remotes = computed(() => ws.value?.remotes ?? [])
const stashes = computed(() => ws.value?.stashes ?? [])
const remoteBranches = computed(() => ws.value?.remoteBranches ?? [])
const tags = computed(() => ws.value?.tags ?? [])
const commitFiles = computed(() => (currentDiffSha.value ? ws.value?.commitFiles?.[currentDiffSha.value] ?? [] : []))
const ignoredFiles = computed(() => ws.value?.ignoredFiles ?? [])
const ignoreDir = computed(() => (ignoreTarget.value.includes('/') ? ignoreTarget.value.slice(0, ignoreTarget.value.lastIndexOf('/')) : ''))
const allStashFilesSelected = computed(
  () => files.value.length > 0 && files.value.every((file) => stashSelection.value.includes(file.path)),
)
const dirty = computed(() => !!status.value?.dirty)
const mergeCanComplete = computed(() => status.value?.operation === 'merge' && !conflictedFiles.value.length)

const sectionTabs = computed<Array<{ key: Section; label: string }>>(() => [
  { key: 'changes', label: t('git.workspace') },
  { key: 'stash', label: t('git.stash') },
  { key: 'branches', label: t('git.branchesTitle') },
  { key: 'history', label: t('git.history') },
  { key: 'diff', label: t('git.diff') },
  { key: 'advanced', label: t('git.advanced') },
])

function toggleSelect(path: string, checked: boolean) {
  if (checked) {
    if (!selectedPaths.value.includes(path)) selectedPaths.value = [...selectedPaths.value, path]
  } else {
    selectedPaths.value = selectedPaths.value.filter((p) => p !== path)
  }
}

function selectGroup(list: GitFileStatus[]) {
  const allSelected = list.length > 0 && list.every((f) => selectedPaths.value.includes(f.path))
  if (allSelected) {
    const paths = new Set(list.map((f) => f.path))
    selectedPaths.value = selectedPaths.value.filter((p) => !paths.has(p))
  } else {
    const merged = new Set([...selectedPaths.value, ...list.map((f) => f.path)])
    selectedPaths.value = Array.from(merged)
  }
}

function isAllSelected(list: GitFileStatus[]): boolean {
  return list.length > 0 && list.every((f) => selectedPaths.value.includes(f.path))
}

function fileBadge(file: GitFileStatus): string {
  if (file.untracked) return '??'
  return `${file.indexStatus.trim()}${file.workStatus.trim()}` || 'M'
}

function fileBadgeClass(file: GitFileStatus): string {
  if (file.conflicted) return 'danger'
  if (file.untracked) return ''
  if (file.staged && !file.unstaged) return 'success'
  return 'warning'
}

/** 新增文件（未跟踪或已加入暂存的新文件）支持查看内容 */
function canViewContent(file: GitFileStatus): boolean {
  return file.untracked || file.indexStatus.includes('A') || file.workStatus.includes('A')
}

function viewFileContent(file: GitFileStatus) {
  contentPath.value = file.path
  contentVisible.value = true
}

function toggleGroup(groupId: string) {
  collapsedGroups[groupId] = !collapsedGroups[groupId]
}

async function trackSingle(file: GitFileStatus) {
  await runAction(() => git.track(props.repoId, [file.path]), t('git.trackSuccess'))
}

async function trackAllUntracked() {
  const list = ungroupedUntracked.value
  if (!list.length) return
  await runAction(() => git.track(props.repoId, list.map((f) => f.path)), t('git.trackSuccess'))
}

async function promptGroupName(title: string, initial: string): Promise<string | null> {
  try {
    const result = await ElMessageBox.prompt(t('git.newGroupPlaceholder'), title, {
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
      inputValue: initial,
      inputValidator: (value: string) => !!(value && value.trim()) || t('git.groupNameRequired'),
    })
    return (result.value || '').trim() || null
  } catch {
    return null
  }
}

async function createGroup(assignFiles: string[] = []): Promise<boolean> {
  const name = await promptGroupName(t('git.newGroupTitle'), t('git.newGroupPromptDefault'))
  if (!name) return false
  try {
    const group = groupsStore.addGroup(props.repoId, name)
    if (assignFiles.length) groupsStore.assignFiles(props.repoId, assignFiles, group.id)
    collapsedGroups[group.id] = false
    return true
  } catch (error) {
    ui.error(errorMessage(error))
    return false
  }
}

async function renameGroup(group: GitFileGroup) {
  const name = await promptGroupName(t('git.renameGroup'), group.name)
  if (!name) return
  try {
    groupsStore.renameGroup(props.repoId, group.id, name)
  } catch (error) {
    ui.error(errorMessage(error))
  }
}

async function deleteGroup(group: GitFileGroup) {
  if (!(await confirmAction(t('git.deleteGroupConfirm', { name: group.name }), t('git.deleteGroup'), t('common.delete')))) return
  groupsStore.removeGroup(props.repoId, group.id)
  delete collapsedGroups[group.id]
}

function assignGroup(file: GitFileStatus, groupId: string | null) {
  groupsStore.assignFiles(props.repoId, [file.path], groupId)
}

async function onGroupCommand(file: GitFileStatus, command: string) {
  if (command === 'new') {
    await createGroup([file.path])
    return
  }
  if (command === 'ungroup') {
    assignGroup(file, null)
    return
  }
  if (command.startsWith('g:')) assignGroup(file, command.slice(2))
}

async function onBatchGroupCommand(command: string) {
  const paths = [...selectedPaths.value]
  if (!paths.length) return
  if (command === 'new') {
    if (await createGroup(paths)) selectedPaths.value = []
    return
  }
  if (command === 'ungroup') {
    groupsStore.assignFiles(props.repoId, paths, null)
    selectedPaths.value = []
    return
  }
  if (command.startsWith('g:')) {
    groupsStore.assignFiles(props.repoId, paths, command.slice(2))
    selectedPaths.value = []
  }
}

async function refresh() {
  if (!desktop) return
  await git.refreshWorkspace(props.repoId)
}

async function runAction(fn: () => Promise<unknown>, successMessage?: string) {
  try {
    await fn()
    if (successMessage) ui.success(successMessage)
  } catch (error) {
    ui.error(error instanceof Error ? error.message : String(error))
  }
}

async function confirmAction(message: string, title?: string, confirmText?: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, title || t('git.confirmTitle'), {
      type: 'warning',
      confirmButtonText: confirmText || t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
    return true
  } catch {
    return false
  }
}

async function stageSelected() {
  const list = files.value.filter((f) => selectedPaths.value.includes(f.path) && (f.unstaged || f.untracked || f.conflicted))
  if (!list.length) {
    ui.warn(t('git.commitNeedFiles'))
    return
  }
  await runAction(() => git.stage(props.repoId, list.map((f) => f.path)))
  selectedPaths.value = selectedPaths.value.filter((p) => !list.some((f) => f.path === p))
}

async function stageSingle(file: GitFileStatus) {
  await runAction(() => git.stage(props.repoId, [file.path]))
}

async function unstageSelected() {
  const list = files.value.filter((f) => selectedPaths.value.includes(f.path) && f.staged)
  if (!list.length) {
    ui.warn(t('git.commitNeedFiles'))
    return
  }
  await runAction(() => git.unstage(props.repoId, list.map((f) => f.path)))
}

async function unstageSingle(file: GitFileStatus) {
  await runAction(() => git.unstage(props.repoId, [file.path]))
}

async function discardSingle(file: GitFileStatus) {
  const message = file.untracked ? t('git.discardUntrackedConfirm', { file: file.path }) : t('git.discardConfirm', { file: file.path })
  if (!(await confirmAction(message, t('git.discard'), t('git.discard')))) return
  await runAction(async () => {
    if (file.untracked) await git.discard(props.repoId, [], [file.path])
    else await git.discard(props.repoId, [file.path], [])
  }, t('git.discarded'))
}

async function discardSelected() {
  const list = files.value.filter((f) => selectedPaths.value.includes(f.path))
  if (!list.length) {
    ui.warn(t('git.commitNeedFiles'))
    return
  }
  if (!(await confirmAction(t('git.discardAllConfirm'), t('git.discard'), t('git.discard')))) return
  const untracked = list.filter((f) => f.untracked).map((f) => f.path)
  const tracked = list.filter((f) => !f.untracked).map((f) => f.path)
  await runAction(async () => {
    await git.discard(props.repoId, tracked, untracked)
  }, t('git.discarded'))
  selectedPaths.value = []
}

async function submitCommit() {
  const wasAmend = amendMode.value
  const message = commitMessage.value.trim()
  const completingMerge = mergeCanComplete.value
  if (wasAmend) {
    if (!message && !stagedFiles.value.length) {
      ui.warn(t('git.amendNeedContent'))
      return
    }
  } else if (!completingMerge) {
    if (!message) {
      ui.warn(t('git.commitNeedMessage'))
      return
    }
    if (!stagedFiles.value.length && !commitOptions.allowEmpty) {
      ui.warn(t('git.commitNeedStaged'))
      return
    }
  }
  try {
    await git.commit(props.repoId, message, wasAmend, completingMerge && !message, { ...commitOptions })
    commitMessage.value = ''
    amendMode.value = false
    commitOptions.allowEmpty = false
    selectedPaths.value = []
    ui.success(wasAmend ? t('git.amendSuccess') : t('git.commitSuccess'))
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    if (text === t('git.taskCanceled')) ui.warn(text)
    else ui.error(text)
  }
}

function openStashDialog(preselected?: string[]) {
  stashForm.message = ''
  const all = files.value
  if (preselected && preselected.length) {
    stashSelection.value = preselected.filter((filePath) => all.some((file) => file.path === filePath))
  } else {
    // 默认选中已跟踪的修改文件；未跟踪文件需手动勾选，避免误从工作区移除
    stashSelection.value = all.filter((file) => !file.untracked).map((file) => file.path)
  }
  stashDialog.value = true
}

function toggleStashFile(filePath: string, checked: boolean) {
  if (checked) {
    if (!stashSelection.value.includes(filePath)) stashSelection.value = [...stashSelection.value, filePath]
  } else {
    stashSelection.value = stashSelection.value.filter((item) => item !== filePath)
  }
}

function toggleAllStashFiles() {
  stashSelection.value = allStashFilesSelected.value ? [] : files.value.map((file) => file.path)
}

function stashFileBadgeClass(status: string): string {
  const code = (status || '').charAt(0).toUpperCase()
  if (code === 'A') return 'success'
  if (code === 'M') return 'warning'
  if (code === 'D') return 'danger'
  if (code === 'R' || code === 'C') return 'primary'
  return ''
}

async function loadStashes() {
  await runAction(() => git.refreshStashes(props.repoId))
}

async function submitStash() {
  const selected = files.value.filter((file) => stashSelection.value.includes(file.path))
  if (!selected.length) {
    ui.warn(t('git.stashNoFilesSelected'))
    return
  }
  try {
    const result = await git.stashPush(props.repoId, {
      message: stashForm.message.trim(),
      includeUntracked: selected.some((file) => file.untracked),
      files: selected.map((file) => file.path),
    })
    const text = `${result.stdout || ''}\n${result.stderr || ''}`
    if (/No local changes to save/i.test(text)) {
      ui.warn(t('git.stashNoChanges'))
      return
    }
    stashDialog.value = false
    stashForm.message = ''
    stashSelection.value = []
    selectedPaths.value = []
    ui.success(t('git.stashPushSuccess'))
  } catch (error) {
    ui.error(errorMessage(error))
  }
}

async function toggleStashFiles(stash: { ref: string }) {
  if (expandedStashRef.value === stash.ref) {
    expandedStashRef.value = ''
    return
  }
  expandedStashRef.value = stash.ref
  await runAction(() => git.loadStashFiles(props.repoId, stash.ref))
}

async function popStash(stash: { ref: string }) {
  if (!(await confirmAction(t('git.stashPopConfirm', { ref: stash.ref }), t('git.stashPop'), t('git.stashPop')))) return
  await runAction(async () => {
    await git.stashPop(props.repoId, stash.ref)
    selectedPaths.value = []
  }, t('git.stashPopSuccess'))
}

async function applyStash(stash: { ref: string }) {
  if (!(await confirmAction(t('git.stashApplyConfirm', { ref: stash.ref }), t('git.stashApply'), t('git.stashApply')))) return
  await runAction(async () => {
    await git.stashApply(props.repoId, stash.ref)
    selectedPaths.value = []
  }, t('git.stashApplySuccess'))
}

async function dropStash(stash: { ref: string }) {
  if (!(await confirmAction(t('git.stashDropConfirm', { ref: stash.ref }), t('git.stashDrop'), t('git.stashDrop')))) return
  await runAction(() => git.stashDrop(props.repoId, stash.ref), t('git.stashDropSuccess'))
}

async function viewStashDiff(stash: { ref: string }) {
  currentDiffMode.value = 'stash'
  currentStashRef.value = stash.ref
  currentDiffFile.value = ''
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'stash', { stash: stash.ref }))
}

async function viewFileDiff(file: GitFileStatus) {
  section.value = 'diff'
  currentDiffMode.value = file.staged && !file.unstaged ? 'staged' : 'worktree'
  currentDiffFile.value = file.path
  await runAction(() => git.loadDiff(props.repoId, currentDiffMode.value, { file: file.path }))
}

async function showStagedDiff() {
  currentDiffMode.value = 'staged'
  currentDiffFile.value = ''
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'staged'))
}

async function showWorktreeDiff() {
  currentDiffMode.value = 'worktree'
  currentDiffFile.value = ''
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'worktree'))
}

async function viewCommit(sha: string) {
  currentDiffMode.value = 'commit'
  currentDiffSha.value = sha
  currentDiffFile.value = ''
  section.value = 'diff'
  await Promise.all([
    runAction(() => git.loadDiff(props.repoId, 'commit', { sha })),
    git.loadCommitFiles(props.repoId, sha),
  ])
}

async function viewCommitFile(sha: string, file: string) {
  currentDiffMode.value = 'commit'
  currentDiffSha.value = sha
  currentDiffFile.value = file
  await runAction(() => git.loadDiff(props.repoId, 'commit', { sha, file }))
}

async function showFullCommitDiff() {
  currentDiffFile.value = ''
  await runAction(() => git.loadDiff(props.repoId, 'commit', { sha: currentDiffSha.value }))
}

async function refreshDiff() {
  if (currentDiffMode.value === 'commit') {
    await runAction(() => git.loadDiff(props.repoId, 'commit', { sha: currentDiffSha.value, file: currentDiffFile.value || undefined }))
  } else if (currentDiffMode.value === 'stash') {
    await runAction(() => git.loadDiff(props.repoId, 'stash', { stash: currentStashRef.value }))
  } else if (currentDiffMode.value === 'compare') {
    await runAction(() => git.loadDiff(props.repoId, 'compare', { base: currentCompareBase.value, compare: currentCompareHead.value }))
  } else {
    await runAction(() => git.loadDiff(props.repoId, currentDiffMode.value, { file: currentDiffFile.value || undefined }))
  }
}

async function checkoutBranch(branch: string) {
  if (!status.value) return
  if (branch === status.value.branch) return
  if (dirty.value) {
    if (!(await confirmAction(t('git.checkoutDirtyWarn'), t('git.warningDirty')))) return
  }
  await runAction(async () => {
    await git.checkout(props.repoId, branch)
    selectedPaths.value = []
  }, t('git.checkoutSuccess'))
}

async function createBranch() {
  let name = ''
  try {
    const result = await ElMessageBox.prompt(t('git.createBranchPlaceholder'), t('git.createBranch'), {
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
      inputPlaceholder: 'feature/my-branch',
    })
    name = (result.value || '').trim()
  } catch {
    return
  }
  if (!name) {
    ui.warn(t('git.branchNameRequired'))
    return
  }
  await runAction(() => git.checkout(props.repoId, name, true), t('git.branchCreateSuccess'))
}

async function mergeInto(branch: string) {
  if (!status.value) return
  const message = `${dirty.value ? `${t('git.statusDirty')}。` : ''}${t('git.mergeConfirm', { source: branch, current: status.value.branch })}`
  if (!(await confirmAction(message, t('git.mergeTitle')))) return
  await runAction(() => git.merge(props.repoId, branch), t('git.mergeSuccess'))
}

async function rebaseOnto(branch: string) {
  if (!status.value) return
  if (!(await confirmAction(t('git.rebaseConfirm', { current: status.value.branch, source: branch }), t('git.rebaseTitle')))) return
  await runAction(() => git.rebase(props.repoId, branch), t('git.rebaseSuccess'))
}

function openDeleteBranch(branch: string) {
  deleteBranchTarget.value = branch
  deleteBranchForce.value = false
  deleteBranchDialog.value = true
}

async function confirmDeleteBranch() {
  const branch = deleteBranchTarget.value
  deleteBranchDialog.value = false
  await runAction(() => git.deleteBranch(props.repoId, branch, deleteBranchForce.value), t('git.branchDeleteSuccess'))
}

async function loadGraph(force = false) {
  showGraph.value = force ? true : !showGraph.value
  if (showGraph.value) await runAction(() => git.loadGraph(props.repoId))
}

function openRemoteDialog(remote: { name: string; url: string }) {
  remoteForm.name = remote.name
  remoteForm.url = remote.url
  remoteDialog.value = true
}

async function saveRemote() {
  if (!remoteForm.url.trim()) {
    ui.warn(t('git.remoteUrlRequired'))
    return
  }
  remoteDialog.value = false
  await runAction(() => git.setRemoteUrl(props.repoId, remoteForm.name, remoteForm.url.trim()), t('git.setRemoteUrlSuccess'))
}

async function runGc() {
  if (!(await confirmAction(t('git.gcConfirm'), 'git gc'))) return
  await runAction(() => git.runGc(props.repoId), t('git.gcSuccess'))
}

async function runFsck() {
  await runAction(() => git.runFsck(props.repoId))
}

async function openFolder() {
  if (!repo.value) return
  try {
    await openLocalPath(repo.value.localPath)
  } catch (error) {
    ui.error(error instanceof Error ? error.message : t('git.openFolderFailed'))
  }
}

/** 在系统文件管理器中定位并选中工作区里的单个文件 */
async function revealFile(file: { path: string }) {
  const root = repo.value?.localPath
  if (!root) return
  const sep = root.includes('\\') ? '\\' : '/'
  const target = `${root.replace(/[\\/]+$/, '')}${sep}${file.path.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep)}`
  try {
    await revealLocalPath(target)
  } catch (error) {
    ui.error(error instanceof Error ? error.message : t('git.openFolderFailed'))
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function operationLabel(operation: string): string {
  if (operation === 'merge') return t('git.operationMerge')
  if (operation === 'rebase') return t('git.operationRebase')
  if (operation === 'cherry-pick') return t('git.operationCherryPick')
  if (operation === 'revert') return t('git.operationRevert')
  return operation
}

function upstreamRemote(): string {
  const upstream = status.value?.upstream || ''
  return upstream.includes('/') ? upstream.split('/')[0] : 'origin'
}

async function fetchRemote() {
  await runAction(() => git.fetchRemote(props.repoId), t('git.fetchSuccess'))
}

async function pullRemote() {
  const current = status.value
  if (!current) return
  if (current.detached || !current.branch) {
    ui.warn(t('git.detachedNoSync'))
    return
  }
  const remote = upstreamRemote()
  const branch = current.branch
  if (!(await confirmAction(t('git.pullConfirm', { remote, branch }), t('git.pull'), t('git.pull')))) return
  await runAction(() => git.pull(props.repoId, remote, branch), t('git.pullSuccess'))
}

async function pushRemote(options: { force?: boolean; publish?: boolean } = {}) {
  const current = status.value
  if (!current) return
  if (current.detached || !current.branch) {
    ui.warn(t('git.detachedNoSync'))
    return
  }
  const remote = upstreamRemote()
  const branch = current.branch
  const needsUpstream = !current.upstream
  if (options.force) {
    if (!(await confirmAction(t('git.forcePushConfirm', { branch, remote }), t('git.forcePush'), t('git.forcePush')))) return
  } else if (options.publish || needsUpstream) {
    if (!(await confirmAction(t('git.publishBranchConfirm', { branch, remote }), t('git.publishBranch'), t('git.publishBranch')))) return
  } else if (!(await confirmAction(t('git.pushConfirm', { branch, remote }), t('git.push'), t('git.push')))) return
  const setUpstream = needsUpstream || !!options.publish
  const success = options.force ? t('git.pushSuccess') : setUpstream ? t('git.publishSuccess') : t('git.pushSuccess')
  await runAction(() => git.push(props.repoId, remote, branch, !!options.force, setUpstream), success)
}

async function operationAction(action: 'abort' | 'continue') {
  const operation = status.value?.operation
  if (!operation) return
  if (action === 'continue' && operation === 'merge') return
  if (action === 'abort') {
    const message = t('git.operationAbortConfirm', { operation: operationLabel(operation) })
    if (!(await confirmAction(message, t('git.operationAbort'), t('git.operationAbort')))) return
  }
  await runAction(
    () => git.operationAction(props.repoId, operation, action),
    action === 'abort' ? t('git.operationAbortSuccess') : t('git.operationContinueSuccess'),
  )
}

async function resolveConflict(file: GitFileStatus, strategy: 'ours' | 'theirs') {
  const actionLabel = strategy === 'ours' ? t('git.conflictOurs') : t('git.conflictTheirs')
  const sideLabel = strategy === 'ours' ? t('git.conflictOursLabel') : t('git.conflictTheirsLabel')
  if (!(await confirmAction(t('git.conflictResolveConfirm', { file: file.path, side: sideLabel }), actionLabel, actionLabel))) return
  await runAction(() => git.resolveConflict(props.repoId, file.path, strategy), t('git.conflictResolved'))
}

async function resetTo(sha: string, mode: 'soft' | 'mixed' | 'hard') {
  const modeLabel = mode === 'soft' ? t('git.resetSoft') : mode === 'mixed' ? t('git.resetMixed') : t('git.resetHard')
  if (!(await confirmAction(t('git.resetConfirm', { sha: shortSha(sha), mode: modeLabel }), t('git.resetTitle'), t('git.reset')))) return
  await runAction(async () => {
    await git.reset(props.repoId, sha, mode)
    selectedPaths.value = []
  }, t('git.resetSuccess'))
}

function onResetCommand(sha: string, mode: string) {
  void resetTo(sha, mode === 'soft' || mode === 'hard' ? mode : 'mixed')
}

async function revertCommit(sha: string) {
  if (!(await confirmAction(t('git.revertConfirm', { sha: shortSha(sha) }), t('git.revert'), t('git.revert')))) return
  await runAction(() => git.revert(props.repoId, sha), t('git.revertSuccess'))
}

async function cherryPickCommit(sha: string) {
  const branch = status.value?.branch || 'HEAD'
  if (!(await confirmAction(t('git.cherryPickConfirm', { sha: shortSha(sha), branch }), t('git.cherryPick'), t('git.cherryPick')))) return
  await runAction(() => git.cherryPick(props.repoId, sha), t('git.cherryPickSuccess'))
}

async function promptRemoveTracked() {
  let filePath = ''
  try {
    const result = await ElMessageBox.prompt(t('git.rmPrompt'), t('git.rmTrackedFile'), {
      confirmButtonText: t('git.rmFile'),
      cancelButtonText: t('common.cancel'),
      inputPlaceholder: 'src/file.txt',
    })
    filePath = (result.value || '').trim()
  } catch {
    return
  }
  if (!filePath) return
  await runAction(async () => {
    await git.removeTracked(props.repoId, [filePath])
    selectedPaths.value = selectedPaths.value.filter((item) => item !== filePath)
  }, t('git.rmSuccess'))
}

async function removeTrackedFile(file: GitFileStatus) {
  if (file.untracked) return
  if (!(await confirmAction(t('git.rmConfirm', { file: file.path }), t('git.rmFile'), t('git.rmFile')))) return
  await runAction(async () => {
    await git.removeTracked(props.repoId, [file.path])
    selectedPaths.value = selectedPaths.value.filter((item) => item !== file.path)
  }, t('git.rmSuccess'))
}

function openIgnoreDialog(file: GitFileStatus) {
  ignoreTarget.value = file.path
  ignoreForm.directory = false
  ignoreForm.local = false
  ignoreDialog.value = true
}

async function submitIgnore() {
  if (!ignoreTarget.value) return
  try {
    const result = await git.ignorePath(props.repoId, {
      file: ignoreTarget.value,
      directory: ignoreForm.directory && !!ignoreDir.value,
      local: ignoreForm.local,
    })
    ignoreDialog.value = false
    if (result.added) ui.success(t('git.ignoreSuccess', { pattern: result.pattern }))
    else ui.warn(t('git.ignoreExists', { pattern: result.pattern }))
  } catch (error) {
    ui.error(errorMessage(error))
  }
}

async function openIgnoredDialog() {
  ignoredDialog.value = true
  await runAction(() => git.refreshIgnored(props.repoId))
}

async function onHunkAction(payload: { file: string; hunkIndex: number; action: 'stage' | 'unstage' | 'discard' }) {
  if (payload.action === 'discard') {
    if (!(await confirmAction(t('git.hunkDiscardConfirm'), t('git.hunkDiscard'), t('git.hunkDiscard')))) return
  }
  const key = payload.action === 'stage' ? 'git.hunkStageSuccess' : payload.action === 'unstage' ? 'git.hunkUnstageSuccess' : 'git.hunkDiscardSuccess'
  await runAction(async () => {
    await git.applyHunk(props.repoId, { file: payload.file, hunkIndex: payload.hunkIndex, mode: payload.action })
    await refreshDiff()
  }, t(key))
}

async function restoreStashFile(stash: { ref: string }, file: { path: string }) {
  const message = t('git.stashRestoreFileConfirm', { ref: stash.ref, file: file.path })
  if (!(await confirmAction(message, t('git.stashRestoreFile'), t('git.stashRestoreFile')))) return
  await runAction(() => git.restoreStashFile(props.repoId, stash.ref, file.path), t('git.stashRestoreFileSuccess'))
}

async function clearStashes() {
  if (!stashes.value.length) return
  const message = t('git.stashClearConfirm', { count: stashes.value.length })
  if (!(await confirmAction(message, t('git.stashClear'), t('git.stashClear')))) return
  await runAction(async () => {
    await git.stashClear(props.repoId)
    expandedStashRef.value = ''
  }, t('git.stashClearSuccess'))
}

async function refreshCommitsOnly() {
  await runAction(async () => {
    // 同步刷新分支状态，保证提交历史页签上的未推送数量与 ahead 一致
    await Promise.all([
      git.refreshCommits(props.repoId, 60, { ...historyFilters }),
      git.refreshStatus(props.repoId),
    ])
  })
}

async function applyHistoryFilters() {
  await refreshCommitsOnly()
}

async function clearHistoryFilters() {
  historyFilters.path = ''
  historyFilters.author = ''
  historyFilters.keyword = ''
  await refreshCommitsOnly()
}

async function viewFileHistory(filePath: string) {
  historyFilters.path = filePath
  historyFilters.author = ''
  historyFilters.keyword = ''
  section.value = 'history'
  await applyHistoryFilters()
}

async function openBlame(file: string) {
  blameTarget.sha = currentDiffMode.value === 'commit' ? currentDiffSha.value : ''
  blameTarget.file = file
  blameDialog.value = true
  await runAction(() => git.loadBlame(props.repoId, { sha: blameTarget.sha || undefined, file }))
}

function blameDate(time?: number): string {
  if (!time) return ''
  try {
    return new Date(time * 1000).toISOString().slice(0, 10)
  } catch {
    return ''
  }
}

async function loadCompareDiff() {
  const base = compareBase.value.trim()
  const head = compareHead.value.trim()
  if (!base || !head) {
    ui.warn(t('git.compareNeedRefs'))
    return
  }
  currentDiffMode.value = 'compare'
  currentDiffFile.value = ''
  currentCompareBase.value = base
  currentCompareHead.value = head
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'compare', { base, compare: head }))
}

async function checkoutRemoteBranch(remoteBranch: { name: string; localName: string }) {
  const local = remoteBranch.localName || remoteBranch.name.split('/').slice(1).join('/')
  if (!(await confirmAction(t('git.checkoutRemoteConfirm', { name: remoteBranch.name, local }), t('git.checkoutRemote'), t('git.checkout')))) return
  await runAction(() => git.checkoutRemote(props.repoId, remoteBranch.name, local), t('git.checkoutRemoteSuccess'))
}

function openTagDialog() {
  tagForm.name = ''
  tagForm.ref = ''
  tagForm.message = ''
  tagDialog.value = true
}

async function submitTag() {
  if (!tagForm.name.trim()) {
    ui.warn(t('git.tagNameRequired'))
    return
  }
  try {
    await git.tagCreate(props.repoId, {
      name: tagForm.name.trim(),
      ref: tagForm.ref.trim() || undefined,
      message: tagForm.message.trim() || undefined,
    })
    tagDialog.value = false
    ui.success(t('git.tagCreateSuccess'))
  } catch (error) {
    ui.error(errorMessage(error))
  }
}

async function deleteTag(tag: { name: string }) {
  if (!(await confirmAction(t('git.tagDeleteConfirm', { name: tag.name }), t('git.tagDelete'), t('common.delete')))) return
  await runAction(() => git.tagDelete(props.repoId, tag.name), t('git.tagDeleteSuccess'))
}

async function pushTag(tag: { name: string }) {
  const remote = upstreamRemote()
  if (!(await confirmAction(t('git.tagPushConfirm', { name: tag.name, remote }), t('git.tagPush'), t('git.tagPush')))) return
  await runAction(() => git.tagPush(props.repoId, tag.name, remote), t('git.tagPushSuccess'))
}

function openAddRemoteDialog() {
  remoteAddForm.name = ''
  remoteAddForm.url = ''
  remoteAddDialog.value = true
}

async function submitAddRemote() {
  if (!remoteAddForm.name.trim() || !remoteAddForm.url.trim()) {
    ui.warn(t('git.remoteRequired'))
    return
  }
  try {
    await git.addRemote(props.repoId, remoteAddForm.name.trim(), remoteAddForm.url.trim())
    remoteAddDialog.value = false
    ui.success(t('git.addRemoteSuccess'))
  } catch (error) {
    ui.error(errorMessage(error))
  }
}

async function removeRemote(remote: { name: string }) {
  if (!(await confirmAction(t('git.removeRemoteConfirm', { name: remote.name }), t('git.removeRemote'), t('common.delete')))) return
  await runAction(() => git.removeRemote(props.repoId, remote.name), t('git.removeRemoteSuccess'))
}

watch(
  () => props.repoId,
  async (id) => {
    selectedPaths.value = []
    commitMessage.value = ''
    section.value = 'changes'
    showGraph.value = false
    contentVisible.value = false
    contentPath.value = ''
    stashDialog.value = false
    stashSelection.value = []
    expandedStashRef.value = ''
    currentStashRef.value = ''
    currentDiffFile.value = ''
    currentCompareBase.value = ''
    currentCompareHead.value = ''
    compareBase.value = ''
    compareHead.value = ''
    amendMode.value = false
    commitOptions.noVerify = false
    commitOptions.allowEmpty = false
    commitOptions.signoff = false
    historyFilters.path = ''
    historyFilters.author = ''
    historyFilters.keyword = ''
    tagDialog.value = false
    remoteAddDialog.value = false
    ignoreDialog.value = false
    ignoredDialog.value = false
    blameDialog.value = false
    if (id && desktop) await git.refreshWorkspace(id)
  },
  { immediate: true },
)

watch(files, (list) => {
  const existing = new Set(list.map((f) => f.path))
  selectedPaths.value = selectedPaths.value.filter((p) => existing.has(p))
})

watch(stashes, async (list) => {
  const ref = expandedStashRef.value
  if (!ref) return
  if (!list.some((item) => item.ref === ref)) {
    expandedStashRef.value = ''
    return
  }
  await git.loadStashFiles(props.repoId, ref)
})

onMounted(() => {
  if (repo.value && desktop) void git.refreshWorkspace(props.repoId)
})
</script>

<template>
  <div v-if="!desktop" class="gm-card">
    <el-alert type="info" :closable="false" show-icon :title="t('git.localOnlyNotice')" />
  </div>
  <div v-else-if="!repo" class="gm-card">
    <div class="gm-empty">{{ t('git.selectLocalRepoHint') }}</div>
  </div>
  <div v-else class="gm-flex-col" style="gap: 12px; min-width: 0">
    <div class="gm-card">
      <div class="gm-flex-between">
        <div class="gm-grow" style="min-width: 0">
          <div class="gm-flex-wrap gm-flex" style="gap: 6px">
            <span style="font-size: 16px; font-weight: 650">{{ repo.repoFullName }}</span>
            <span v-if="status" class="gm-chip primary"><el-icon><Connection /></el-icon>{{ status.branch || 'HEAD' }}</span>
            <span v-if="status?.detached" class="gm-chip warning">{{ t('git.detachedHead') }}</span>
            <span v-if="status && status.ahead > 0" class="gm-chip info"><el-icon><ArrowUp /></el-icon>{{ t('git.ahead', { count: status.ahead }) }}</span>
            <span v-if="status && status.behind > 0" class="gm-chip info"><el-icon><ArrowDown /></el-icon>{{ t('git.behind', { count: status.behind }) }}</span>
            <span v-if="status" class="gm-chip" :class="status.dirty ? 'warning' : 'success'">{{ status.dirty ? t('git.statusDirty') : t('git.statusClean') }}</span>
            <span v-if="status?.upstream" class="gm-chip">{{ t('git.upstream') }}: {{ status.upstream }}</span>
          </div>
          <div class="gm-small gm-tertiary gm-ellipsis gm-mt-8" :class="{ 'gm-private': settingsStore.settings.privacyMode }" :title="repo.localPath">
            {{ t('git.localPath') }}：{{ repo.localPath }}
          </div>
          <div v-if="status && !status.upstream && !status.detached" class="gm-small gm-tertiary">{{ t('git.noUpstream') }}</div>
          <div v-if="!repo.userName && status" class="gm-small gm-tertiary">{{ t('git.userNotConfigured') }} · {{ t('git.userConfigHint') }}</div>
        </div>
        <div class="gm-flex-wrap gm-flex" style="gap: 6px; justify-content: flex-end">
          <el-button size="small" :loading="!!ws?.busy" @click="fetchRemote"><el-icon><Download /></el-icon><span>{{ t('git.fetch') }}</span></el-button>
          <el-button size="small" :loading="!!ws?.busy" :disabled="!status || status.detached" @click="pullRemote"><el-icon><ArrowDown /></el-icon><span>{{ t('git.pull') }}</span></el-button>
          <el-button size="small" type="primary" :loading="!!ws?.busy" :disabled="!status || status.detached" @click="pushRemote()"><el-icon><Upload /></el-icon><span>{{ status && !status.upstream ? t('git.publishBranch') : t('git.push') }}</span></el-button>
          <el-button v-if="status?.upstream" size="small" type="warning" plain :loading="!!ws?.busy" :disabled="!status || status.detached" @click="pushRemote({ force: true })"><el-icon><Warning /></el-icon><span>{{ t('git.forcePush') }}</span></el-button>
          <el-button size="small" :loading="ws?.statusLoading" @click="refresh"><el-icon><Refresh /></el-icon><span>{{ t('git.refreshStatus') }}</span></el-button>
          <el-button size="small" @click="openFolder"><el-icon><FolderOpened /></el-icon><span>{{ t('git.openFolder') }}</span></el-button>
        </div>
      </div>
      <el-alert v-if="ws?.statusError" type="error" :title="ws.statusError" :closable="false" show-icon class="gm-mt-8" />
      <div v-if="status?.operation" class="gm-op-banner gm-mt-8">
        <div class="gm-flex-wrap gm-flex" style="gap: 6px; align-items: center">
          <el-icon style="color: var(--gm-warning)"><Warning /></el-icon>
          <span class="gm-small" style="font-weight: 600; color: var(--gm-warning)">{{ t('git.operationInProgress', { operation: operationLabel(status.operation) }) }}</span>
        </div>
        <div class="gm-flex-wrap gm-flex gm-mt-8" style="gap: 6px; align-items: center">
          <el-button size="small" type="danger" plain :loading="!!ws?.busy" @click="operationAction('abort')">{{ t('git.operationAbort') }}</el-button>
          <el-button v-if="status.operation !== 'merge'" size="small" type="primary" :loading="!!ws?.busy" @click="operationAction('continue')">{{ t('git.operationContinue') }}</el-button>
          <span v-if="status.operation === 'merge'" class="gm-small gm-tertiary">{{ t('git.operationMergeContinueHint') }}</span>
        </div>
      </div>
    </div>

    <div class="gm-card gm-card-flush">
      <div class="gm-tabs" style="padding: 0 8px">
        <button v-for="tab in sectionTabs" :key="tab.key" class="gm-tab" :class="{ active: section === tab.key }" @click="section = tab.key">
          {{ tab.label }}
          <span v-if="tab.key === 'changes' && files.length" class="gm-chip" style="padding: 0 6px">{{ files.length }}</span>
          <span v-else-if="tab.key === 'stash' && stashes.length" class="gm-chip" style="padding: 0 6px">{{ stashes.length }}</span>
          <span
            v-else-if="tab.key === 'history' && unpushedCount > 0"
            class="gm-chip warning"
            style="padding: 0 6px"
            :title="t('git.commitNotPushed')"
          >{{ unpushedCount }}</span>
        </button>
      </div>
    </div>

    <!-- 工作区 -->
    <div v-if="section === 'changes'" class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('git.workspace') }}</span>
        <div class="gm-flex-wrap gm-flex" style="gap: 6px">
          <el-button size="small" :disabled="!selectedPaths.length" @click="stageSelected">{{ t('git.stageSelected') }}</el-button>
          <el-button size="small" :disabled="!selectedPaths.length" @click="unstageSelected">{{ t('git.unstageSelected') }}</el-button>
          <el-button size="small" type="danger" plain :disabled="!selectedPaths.length" @click="discardSelected">{{ t('git.discard') }}</el-button>
          <el-button size="small" :disabled="!stagedFiles.length" @click="showStagedDiff"><el-icon><View /></el-icon><span>{{ t('git.diffStaged') }}</span></el-button>
          <el-button size="small" :disabled="!selectedPaths.length" @click="openStashDialog(selectedPaths)"><el-icon><Download /></el-icon><span>{{ t('git.stashSelected') }}</span></el-button>
          <el-button size="small" @click="createGroup()"><el-icon><FolderAdd /></el-icon><span>{{ t('git.newGroup') }}</span></el-button>
          <el-dropdown trigger="click" :disabled="!selectedPaths.length" @command="(cmd: string) => onBatchGroupCommand(cmd)">
            <el-button size="small" :disabled="!selectedPaths.length"><el-icon><FolderAdd /></el-icon><span>{{ t('git.moveToGroup') }}<template v-if="selectedPaths.length">（{{ selectedPaths.length }}）</template></span></el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="g in repoGroups" :key="g.id" :command="`g:${g.id}`">{{ g.name }}</el-dropdown-item>
                <el-dropdown-item command="new" :divided="repoGroups.length > 0">{{ t('git.newGroup') }}</el-dropdown-item>
                <el-dropdown-item v-if="selectedGroupedFiles.length" command="ungroup" :divided="true">{{ t('git.removeFromGroup') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-button size="small" @click="openIgnoredDialog"><el-icon><Hide /></el-icon><span>{{ t('git.ignoredFiles') }}</span></el-button>
          <el-button size="small" @click="promptRemoveTracked"><el-icon><Delete /></el-icon><span>{{ t('git.rmTrackedFile') }}</span></el-button>
        </div>
      </div>
      <div v-if="repoGroups.length" class="gm-small gm-tertiary gm-mb-8">{{ t('git.groupHint') }}</div>

      <div v-if="ws?.statusLoading && !status" class="gm-small gm-muted">{{ t('common.loading') }}</div>
      <div v-else-if="status && !files.length" class="gm-empty" style="padding: 16px">
        <el-icon class="gm-empty-icon"><Files /></el-icon>
        <p style="margin: 0">{{ t('git.noFiles') }}</p>
      </div>
      <div v-else class="gm-flex-col" style="gap: 12px">
        <!-- 自定义分组（仅本地整理，不改动 Git 状态） -->
        <div v-for="group in repoGroups" :key="group.id" class="gm-file-group">
          <div class="gm-flex-between gm-mb-8" style="gap: 8px; align-items: center">
            <button type="button" class="gm-file-group-head" :aria-expanded="!collapsedGroups[group.id]" @click="toggleGroup(group.id)">
              <el-icon><component :is="collapsedGroups[group.id] ? ArrowRight : ArrowDown" /></el-icon>
              <el-icon><FolderAdd /></el-icon>
              <span class="gm-file-group-name">{{ group.name }}</span>
              <span class="gm-chip">{{ (groupedFiles.get(group.id) || []).length }}</span>
            </button>
            <div class="gm-flex" style="gap: 2px; flex-shrink: 0">
              <el-button text size="small" :title="t('git.renameGroup')" :aria-label="t('git.renameGroup')" @click="renameGroup(group)"><el-icon><Edit /></el-icon></el-button>
              <el-button text size="small" type="danger" :title="t('git.deleteGroup')" :aria-label="t('git.deleteGroup')" @click="deleteGroup(group)"><el-icon><Delete /></el-icon></el-button>
              <el-button v-if="(groupedFiles.get(group.id) || []).length" text size="small" @click="selectGroup(groupedFiles.get(group.id) || [])">{{ isAllSelected(groupedFiles.get(group.id) || []) ? t('common.none') : t('common.all') }}</el-button>
            </div>
          </div>
          <div v-if="!collapsedGroups[group.id]" class="gm-flex-col" style="gap: 6px">
            <div v-if="!(groupedFiles.get(group.id) || []).length" class="gm-small gm-muted">{{ t('git.groupEmpty') }}</div>
            <div v-for="file in (groupedFiles.get(group.id) || [])" :key="'g-' + group.id + '-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center; flex-wrap: wrap">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip" :class="fileBadgeClass(file)">{{ fileBadge(file) }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}<span v-if="file.origPath" class="gm-tertiary"> ← {{ file.origPath }}</span></span>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
                <el-button v-if="canViewContent(file)" size="small" @click="viewFileContent(file)"><el-icon><Document /></el-icon><span>{{ t('git.viewContent') }}</span></el-button>
                <el-button v-if="!file.untracked" size="small" @click="viewFileDiff(file)">{{ t('git.viewDiff') }}</el-button>
                <el-button v-if="file.untracked" size="small" @click="trackSingle(file)">{{ t('git.track') }}</el-button>
                <el-button v-else-if="file.staged" size="small" @click="unstageSingle(file)">{{ t('git.unstage') }}</el-button>
                <el-button v-else size="small" @click="stageSingle(file)">{{ t('git.stage') }}</el-button>
                <el-button size="small" type="danger" plain @click="discardSingle(file)">{{ t('git.discard') }}</el-button>
                <el-button v-if="desktop" size="small" text :title="t('git.revealInFolder')" :aria-label="t('git.revealInFolder')" @click="revealFile(file)"><el-icon><FolderOpened /></el-icon></el-button>
                <el-button v-if="file.untracked" size="small" text :title="t('git.ignore')" :aria-label="t('git.ignore')" @click="openIgnoreDialog(file)"><el-icon><Hide /></el-icon></el-button>
                <el-button v-else size="small" text type="danger" :title="t('git.rmFile')" :aria-label="t('git.rmFile')" @click="removeTrackedFile(file)"><el-icon><Delete /></el-icon></el-button>
                <el-button size="small" text :title="t('git.removeFromGroup')" :aria-label="t('git.removeFromGroup')" @click="assignGroup(file, null)"><el-icon><Close /></el-icon></el-button>
              </div>
            </div>
          </div>
        </div>

        <!-- 冲突 -->
        <div v-if="ungroupedConflicted.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small" style="color: var(--gm-danger); font-weight: 600">{{ t('git.conflictedTitle') }}（{{ ungroupedConflicted.length }}）</span>
            <el-button text size="small" @click="selectGroup(ungroupedConflicted)">{{ isAllSelected(ungroupedConflicted) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in ungroupedConflicted" :key="'c-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center; flex-wrap: wrap">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip danger">{{ file.indexStatus }}{{ file.workStatus }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
                <el-button size="small" @click="viewFileDiff(file)">{{ t('git.viewDiff') }}</el-button>
                <el-button size="small" @click="resolveConflict(file, 'ours')">{{ t('git.conflictOurs') }}</el-button>
                <el-button size="small" @click="resolveConflict(file, 'theirs')">{{ t('git.conflictTheirs') }}</el-button>
                <el-button size="small" @click="stageSingle(file)">{{ t('git.stage') }}</el-button>
                <el-button v-if="desktop" size="small" text :title="t('git.revealInFolder')" :aria-label="t('git.revealInFolder')" @click="revealFile(file)"><el-icon><FolderOpened /></el-icon></el-button>
                <el-dropdown trigger="click" @command="(cmd: string) => onGroupCommand(file, cmd)">
                  <el-button size="small" text :title="t('git.moveToGroup')" :aria-label="t('git.moveToGroup')"><el-icon><FolderAdd /></el-icon></el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-for="g in repoGroups" :key="g.id" :command="`g:${g.id}`" :disabled="groupOf(file) === g.id">{{ g.name }}</el-dropdown-item>
                      <el-dropdown-item v-if="groupOf(file)" command="ungroup" :divided="repoGroups.length > 0">{{ t('git.removeFromGroup') }}</el-dropdown-item>
                      <el-dropdown-item command="new" :divided="repoGroups.length > 0 || !!groupOf(file)">{{ t('git.newGroup') }}</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </div>

        <!-- 已暂存 -->
        <div v-if="ungroupedStaged.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.stagedTitle') }}（{{ ungroupedStaged.length }}）</span>
            <el-button text size="small" @click="selectGroup(ungroupedStaged)">{{ isAllSelected(ungroupedStaged) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in ungroupedStaged" :key="'s-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center; flex-wrap: wrap">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip success">{{ file.indexStatus }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}<span v-if="file.origPath" class="gm-tertiary"> ← {{ file.origPath }}</span></span>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
                <el-button v-if="canViewContent(file)" size="small" @click="viewFileContent(file)"><el-icon><Document /></el-icon><span>{{ t('git.viewContent') }}</span></el-button>
                <el-button size="small" @click="unstageSingle(file)">{{ t('git.unstage') }}</el-button>
                <el-button v-if="desktop" size="small" text :title="t('git.revealInFolder')" :aria-label="t('git.revealInFolder')" @click="revealFile(file)"><el-icon><FolderOpened /></el-icon></el-button>
                <el-button size="small" text type="danger" :title="t('git.rmFile')" :aria-label="t('git.rmFile')" @click="removeTrackedFile(file)"><el-icon><Delete /></el-icon></el-button>
                <el-dropdown trigger="click" @command="(cmd: string) => onGroupCommand(file, cmd)">
                  <el-button size="small" text :title="t('git.moveToGroup')" :aria-label="t('git.moveToGroup')"><el-icon><FolderAdd /></el-icon></el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-for="g in repoGroups" :key="g.id" :command="`g:${g.id}`" :disabled="groupOf(file) === g.id">{{ g.name }}</el-dropdown-item>
                      <el-dropdown-item v-if="groupOf(file)" command="ungroup" :divided="repoGroups.length > 0">{{ t('git.removeFromGroup') }}</el-dropdown-item>
                      <el-dropdown-item command="new" :divided="repoGroups.length > 0 || !!groupOf(file)">{{ t('git.newGroup') }}</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </div>

        <!-- 未暂存 -->
        <div v-if="ungroupedUnstaged.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.modifiedTitle') }}（{{ ungroupedUnstaged.length }}）</span>
            <el-button text size="small" @click="selectGroup(ungroupedUnstaged)">{{ isAllSelected(ungroupedUnstaged) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in ungroupedUnstaged" :key="'m-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center; flex-wrap: wrap">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip warning">{{ file.workStatus }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
                <el-button size="small" @click="viewFileDiff(file)">{{ t('git.viewDiff') }}</el-button>
                <el-button size="small" @click="stageSingle(file)">{{ t('git.stage') }}</el-button>
                <el-button size="small" type="danger" plain @click="discardSingle(file)">{{ t('git.discard') }}</el-button>
                <el-button v-if="desktop" size="small" text :title="t('git.revealInFolder')" :aria-label="t('git.revealInFolder')" @click="revealFile(file)"><el-icon><FolderOpened /></el-icon></el-button>
                <el-button size="small" text type="danger" :title="t('git.rmFile')" :aria-label="t('git.rmFile')" @click="removeTrackedFile(file)"><el-icon><Delete /></el-icon></el-button>
                <el-dropdown trigger="click" @command="(cmd: string) => onGroupCommand(file, cmd)">
                  <el-button size="small" text :title="t('git.moveToGroup')" :aria-label="t('git.moveToGroup')"><el-icon><FolderAdd /></el-icon></el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-for="g in repoGroups" :key="g.id" :command="`g:${g.id}`" :disabled="groupOf(file) === g.id">{{ g.name }}</el-dropdown-item>
                      <el-dropdown-item v-if="groupOf(file)" command="ungroup" :divided="repoGroups.length > 0">{{ t('git.removeFromGroup') }}</el-dropdown-item>
                      <el-dropdown-item command="new" :divided="repoGroups.length > 0 || !!groupOf(file)">{{ t('git.newGroup') }}</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </div>

        <!-- 未跟踪 -->
        <div v-if="ungroupedUntracked.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.untrackedTitle') }}（{{ ungroupedUntracked.length }}）</span>
            <div class="gm-flex-wrap gm-flex" style="gap: 4px">
              <el-button text size="small" @click="trackAllUntracked">{{ t('git.trackAll') }}</el-button>
              <el-button text size="small" @click="selectGroup(ungroupedUntracked)">{{ isAllSelected(ungroupedUntracked) ? t('common.none') : t('common.all') }}</el-button>
            </div>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in ungroupedUntracked" :key="'u-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center; flex-wrap: wrap">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip">??</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
                <el-button size="small" @click="viewFileContent(file)"><el-icon><Document /></el-icon><span>{{ t('git.viewContent') }}</span></el-button>
                <el-button size="small" @click="trackSingle(file)">{{ t('git.track') }}</el-button>
                <el-button size="small" type="danger" plain @click="discardSingle(file)">{{ t('git.discard') }}</el-button>
                <el-button v-if="desktop" size="small" text :title="t('git.revealInFolder')" :aria-label="t('git.revealInFolder')" @click="revealFile(file)"><el-icon><FolderOpened /></el-icon></el-button>
                <el-button size="small" text :title="t('git.ignore')" :aria-label="t('git.ignore')" @click="openIgnoreDialog(file)"><el-icon><Hide /></el-icon></el-button>
                <el-dropdown trigger="click" @command="(cmd: string) => onGroupCommand(file, cmd)">
                  <el-button size="small" text :title="t('git.moveToGroup')" :aria-label="t('git.moveToGroup')"><el-icon><FolderAdd /></el-icon></el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-for="g in repoGroups" :key="g.id" :command="`g:${g.id}`" :disabled="groupOf(file) === g.id">{{ g.name }}</el-dropdown-item>
                      <el-dropdown-item v-if="groupOf(file)" command="ungroup" :divided="repoGroups.length > 0">{{ t('git.removeFromGroup') }}</el-dropdown-item>
                      <el-dropdown-item command="new" :divided="repoGroups.length > 0 || !!groupOf(file)">{{ t('git.newGroup') }}</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="gm-divider" />
      <div class="gm-card-title" style="margin-bottom: 8px">{{ t('git.commitPanel') }}</div>
      <div class="gm-flex-wrap gm-flex gm-mb-8" style="gap: 4px 10px; align-items: center">
        <el-checkbox v-model="amendMode">{{ t('git.amendMode') }}</el-checkbox>
        <el-checkbox v-model="commitOptions.noVerify" :title="t('git.commitOptionNoVerifyHint')">{{ t('git.commitOptionNoVerify') }}</el-checkbox>
        <el-checkbox v-model="commitOptions.allowEmpty" :title="t('git.commitOptionAllowEmptyHint')">{{ t('git.commitOptionAllowEmpty') }}</el-checkbox>
        <el-checkbox v-model="commitOptions.signoff" :title="t('git.commitOptionSignoffHint')">{{ t('git.commitOptionSignoff') }}</el-checkbox>
        <span v-if="amendMode" class="gm-small gm-tertiary">{{ t('git.amendHint') }}</span>
      </div>
      <el-input v-model="commitMessage" type="textarea" :rows="3" :placeholder="t('git.commitMessagePlaceholder')" maxlength="500" show-word-limit />
      <div class="gm-flex-wrap gm-flex gm-mt-8">
        <el-button type="primary" :loading="!!ws?.busy" :disabled="amendMode ? (!stagedFiles.length && !commitMessage.trim()) : (!mergeCanComplete && (!commitMessage.trim() || (!stagedFiles.length && !commitOptions.allowEmpty)))" @click="submitCommit">{{ t('git.commit') }}{{ amendMode ? ' (Amend)' : '' }}（{{ stagedFiles.length }}）</el-button>
        <el-button v-if="git.commitTask.taskId && git.commitTask.repoId === props.repoId" type="danger" plain :loading="git.commitTask.canceling" @click="git.cancelCommit()">{{ t('git.cancelCommit') }}</el-button>
        <span class="gm-small gm-tertiary">{{ stagedFiles.length ? t('git.statusSummary', { staged: stagedFiles.length, modified: unstagedFiles.length, untracked: untrackedFiles.length, conflicted: conflictedFiles.length }) : t('git.commitNeedStaged') }}</span>
      </div>
      <el-alert v-if="status?.conflicted" type="warning" :closable="false" show-icon :title="t('git.conflictHint')" class="gm-mt-8" />
      <el-alert v-if="conflictedFiles.length" type="warning" :closable="false" show-icon :title="t('git.conflictHint')" class="gm-mt-8" />
    </div>

    <!-- Stash 储藏 -->
    <div v-else-if="section === 'stash'" class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('git.stashTitle') }}<span v-if="stashes.length" class="gm-small gm-tertiary" style="font-weight: 400"> · {{ stashes.length }}</span></span>
        <div class="gm-flex-wrap gm-flex" style="gap: 6px">
          <el-button size="small" :loading="!!ws?.stashesLoading" @click="loadStashes"><el-icon><Refresh /></el-icon></el-button>
          <el-button size="small" type="danger" plain :disabled="!stashes.length" :loading="!!ws?.busy" @click="clearStashes">{{ t('git.stashClear') }}</el-button>
          <el-button size="small" type="primary" :disabled="!status?.dirty" @click="openStashDialog"><el-icon><Download /></el-icon><span>{{ t('git.stashPush') }}</span></el-button>
        </div>
      </div>
      <div class="gm-small gm-muted gm-mb-8">{{ t('git.stashDesc') }}</div>
      <StateBlock :loading="!!ws?.stashesLoading && !stashes.length" :empty="!ws?.stashesLoading && !stashes.length" :empty-text="t('git.stashListEmpty')">
        <div class="gm-list">
          <div v-for="stash in stashes" :key="stash.ref" class="gm-stash-item">
            <div class="gm-list-row" style="padding: 8px 10px; align-items: center; flex-wrap: wrap">
              <div class="gm-grow" style="min-width: 0">
                <div class="gm-flex-wrap gm-flex" style="gap: 6px; align-items: center">
                  <span class="gm-chip primary gm-mono">{{ stash.ref }}</span>
                  <span style="font-weight: 500; word-break: break-word">{{ stash.message || 'WIP' }}</span>
                </div>
                <div class="gm-flex-wrap gm-flex gm-small gm-tertiary gm-mt-8" style="gap: 4px 10px">
                  <span class="gm-mono">{{ shortSha(stash.sha) }}</span>
                  <span v-if="stash.date">{{ formatRelative(stash.date, settingsStore.locale) }}</span>
                </div>
              </div>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
                <el-button size="small" @click="toggleStashFiles(stash)"><el-icon><Files /></el-icon><span>{{ expandedStashRef === stash.ref ? t('common.collapse') : t('git.stashViewFiles') }}</span></el-button>
                <el-button size="small" @click="viewStashDiff(stash)"><el-icon><View /></el-icon><span>{{ t('git.viewDiff') }}</span></el-button>
                <el-button size="small" @click="applyStash(stash)">{{ t('git.stashApply') }}</el-button>
                <el-button size="small" type="primary" @click="popStash(stash)">{{ t('git.stashPop') }}</el-button>
                <el-button size="small" type="danger" plain @click="dropStash(stash)">{{ t('git.stashDrop') }}</el-button>
              </div>
            </div>
            <div v-if="expandedStashRef === stash.ref" class="gm-stash-files">
              <div v-if="ws?.stashFilesLoading?.[stash.ref]" class="gm-small gm-muted">{{ t('git.stashFilesLoading') }}</div>
              <div v-else-if="!(ws?.stashFiles?.[stash.ref] || []).length" class="gm-small gm-muted">{{ t('git.stashFilesEmpty') }}</div>
              <div v-else class="gm-flex-col" style="gap: 4px">
                <div v-for="file in ws?.stashFiles?.[stash.ref] || []" :key="file.status + ':' + file.path" class="gm-stash-file-row">
                  <span class="gm-chip" :class="stashFileBadgeClass(file.status)">{{ file.status }}</span>
                  <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}<span v-if="file.origPath" class="gm-tertiary"> ← {{ file.origPath }}</span></span>
                  <el-button size="small" text type="primary" :disabled="!!ws?.busy" @click="restoreStashFile(stash, file)">{{ t('git.stashRestoreFile') }}</el-button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </StateBlock>
    </div>

    <!-- 分支 -->
    <div v-else-if="section === 'branches'" class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('git.branchesTitle') }}</span>
        <div class="gm-flex-wrap gm-flex">
          <el-button size="small" @click="git.refreshBranches(repoId)"><el-icon><Refresh /></el-icon></el-button>
          <el-button size="small" type="primary" @click="createBranch"><el-icon><Plus /></el-icon><span>{{ t('git.createBranch') }}</span></el-button>
        </div>
      </div>
      <StateBlock :loading="!!ws?.branchesLoading && !branches.length" :empty="!ws?.branchesLoading && !branches.length" :empty-text="t('git.branchesEmpty')">
        <div class="gm-list">
          <div v-for="branch in branches" :key="branch.name" class="gm-list-row" style="align-items: center; padding: 8px 10px; flex-wrap: wrap">
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <span style="font-weight: 600">{{ branch.name }}</span>
                <span v-if="branch.current" class="gm-chip primary">{{ t('git.currentBranch') }}</span>
                <span v-if="branch.upstream" class="gm-chip">→ {{ branch.upstream }}</span>
              </div>
              <div class="gm-small gm-muted gm-ellipsis gm-mt-8" :title="branch.subject">{{ shortSha(branch.commitSha) }} · {{ branch.subject || t('common.noData') }}</div>
            </div>
            <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
              <el-button v-if="!branch.current" size="small" @click="checkoutBranch(branch.name)"><el-icon><Switch /></el-icon><span>{{ t('git.switchBranch') }}</span></el-button>
              <el-button v-if="!branch.current" size="small" :loading="!!ws?.busy" @click="mergeInto(branch.name)">{{ t('git.mergeBranch') }}</el-button>
              <el-button v-if="!branch.current" size="small" :loading="!!ws?.busy" @click="rebaseOnto(branch.name)">{{ t('git.rebaseBranch') }}</el-button>
              <el-button v-if="!branch.current" size="small" type="danger" plain @click="openDeleteBranch(branch.name)"><el-icon><Delete /></el-icon></el-button>
            </div>
          </div>
        </div>
      </StateBlock>

      <div class="gm-divider" />
      <div class="gm-card-title" style="margin-bottom: 8px">
        <span>{{ t('git.remoteBranchesTitle') }}<span v-if="remoteBranches.length" class="gm-small gm-tertiary" style="font-weight: 400"> · {{ remoteBranches.length }}</span></span>
        <el-button size="small" :loading="!!ws?.remoteBranchesLoading" @click="git.refreshRemoteBranches(repoId)"><el-icon><Refresh /></el-icon></el-button>
      </div>
      <StateBlock :loading="!!ws?.remoteBranchesLoading && !remoteBranches.length" :empty="!ws?.remoteBranchesLoading && !remoteBranches.length" :empty-text="t('git.remoteBranchesEmpty')">
        <div class="gm-list">
          <div v-for="rb in remoteBranches" :key="rb.name" class="gm-list-row" style="align-items: center; padding: 8px 10px; flex-wrap: wrap">
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <span class="gm-mono" style="font-weight: 500">{{ rb.name }}</span>
                <span v-if="branches.some((b) => b.name === rb.localName)" class="gm-chip success">{{ rb.localName }}</span>
              </div>
              <div class="gm-small gm-muted gm-ellipsis gm-mt-8" :title="rb.subject">{{ shortSha(rb.sha) }} · {{ rb.subject || t('common.noData') }}</div>
            </div>
            <el-button v-if="!branches.some((b) => b.name === rb.localName)" size="small" :loading="!!ws?.busy" @click="checkoutRemoteBranch(rb)">{{ t('git.checkoutRemote') }}</el-button>
          </div>
        </div>
      </StateBlock>

      <div class="gm-divider" />
      <div class="gm-card-title" style="margin-bottom: 8px">
        <span>{{ t('git.tagsTitle') }}<span v-if="tags.length" class="gm-small gm-tertiary" style="font-weight: 400"> · {{ tags.length }}</span></span>
        <div class="gm-flex-wrap gm-flex" style="gap: 6px">
          <el-button size="small" :loading="!!ws?.tagsLoading" @click="git.refreshTags(repoId)"><el-icon><Refresh /></el-icon></el-button>
          <el-button size="small" type="primary" @click="openTagDialog"><el-icon><PriceTag /></el-icon><span>{{ t('git.tagCreate') }}</span></el-button>
        </div>
      </div>
      <StateBlock :loading="!!ws?.tagsLoading && !tags.length" :empty="!ws?.tagsLoading && !tags.length" :empty-text="t('git.tagsEmpty')">
        <div class="gm-list">
          <div v-for="tag in tags" :key="tag.name" class="gm-list-row" style="align-items: center; padding: 8px 10px; flex-wrap: wrap">
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px; align-items: center">
                <el-icon class="gm-muted"><PriceTag /></el-icon>
                <span style="font-weight: 600">{{ tag.name }}</span>
                <span class="gm-mono gm-small gm-tertiary">{{ shortSha(tag.sha) }}</span>
                <span v-if="tag.date" class="gm-small gm-tertiary">{{ formatRelative(tag.date, settingsStore.locale) }}</span>
              </div>
              <div v-if="tag.subject" class="gm-small gm-muted gm-ellipsis gm-mt-8" :title="tag.subject">{{ tag.subject }}</div>
            </div>
            <div class="gm-flex-wrap gm-flex" style="gap: 4px; justify-content: flex-end">
              <el-button size="small" :loading="!!ws?.busy" @click="pushTag(tag)">{{ t('git.tagPush') }}</el-button>
              <el-button size="small" type="danger" plain @click="deleteTag(tag)">{{ t('git.tagDelete') }}</el-button>
            </div>
          </div>
        </div>
      </StateBlock>
    </div>

    <!-- 历史 -->
    <div v-else-if="section === 'history'" class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('git.historyTitle') }}<span class="gm-small gm-tertiary" style="font-weight: 400"> · {{ t('git.historyLimited', { count: 60 }) }}</span></span>
        <div class="gm-flex-wrap gm-flex">
          <el-button size="small" :loading="!!ws?.commitsLoading" @click="refreshCommitsOnly"><el-icon><Refresh /></el-icon></el-button>
          <el-button size="small" :loading="!!ws?.graphLoading" @click="loadGraph()">{{ showGraph ? t('common.collapse') : t('git.graphToggle') }}</el-button>
        </div>
      </div>
      <div class="gm-flex-wrap gm-flex gm-mb-12" style="gap: 6px">
        <el-input v-model="historyFilters.path" size="small" :placeholder="t('git.historyFilterPath')" style="width: 190px" clearable @keyup.enter="applyHistoryFilters" />
        <el-input v-model="historyFilters.author" size="small" :placeholder="t('git.historyFilterAuthor')" style="width: 140px" clearable @keyup.enter="applyHistoryFilters" />
        <el-input v-model="historyFilters.keyword" size="small" :placeholder="t('git.historyFilterKeyword')" style="width: 190px" clearable @keyup.enter="applyHistoryFilters" />
        <el-button size="small" type="primary" :loading="!!ws?.commitsLoading" @click="applyHistoryFilters"><el-icon><Search /></el-icon><span>{{ t('git.historyFilterApply') }}</span></el-button>
        <el-button size="small" @click="clearHistoryFilters">{{ t('git.historyFilterClear') }}</el-button>
      </div>
      <div v-if="showGraph" class="gm-code-view gm-mb-12">
        <div class="gm-code-body" style="max-height: 280px">
          <pre style="margin: 0; padding: 10px; font-size: 12px">{{ ws?.graphText || t('common.noData') }}</pre>
        </div>
      </div>
      <StateBlock :loading="!!ws?.commitsLoading && !commits.length" :empty="!ws?.commitsLoading && !commits.length" :empty-text="historyFilters.path || historyFilters.author || historyFilters.keyword ? t('git.historyNoFiltered') : t('git.historyEmpty')">
        <div class="gm-list">
          <div v-for="commit in commits" :key="commit.sha" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="viewCommit(commit.sha)" @keydown.enter="viewCommit(commit.sha)">
            <div class="gm-grow" style="min-width: 0">
              <div style="font-weight: 500; word-break: break-word">{{ commit.subject }}</div>
              <div class="gm-flex-wrap gm-flex gm-small gm-muted gm-mt-8" style="gap: 4px 10px">
                <span class="gm-mono">{{ shortSha(commit.sha) }}</span>
                <span>{{ commit.authorName }}</span>
                <span>{{ formatRelative(commit.date, settingsStore.locale) }}</span>
                <span v-if="commit.refs" class="gm-chip primary gm-small">{{ commit.refs }}</span>
                <span v-if="commit.pushed === false" class="gm-chip warning gm-small">{{ t('git.commitNotPushed') }}</span>
                <span v-else-if="commit.pushed === true" class="gm-chip success gm-small">{{ t('git.commitPushed') }}</span>
              </div>
            </div>
            <el-icon class="gm-muted"><View /></el-icon>
          </div>
        </div>
      </StateBlock>
    </div>

    <!-- 差异 -->
    <div v-else-if="section === 'diff'" class="gm-card">
      <div class="gm-card-title">
        <span>{{ ws?.diffLabel || t('git.diff') }}</span>
        <el-button size="small" :loading="!!ws?.diffLoading" @click="refreshDiff"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
      </div>
      <div class="gm-flex-wrap gm-flex gm-mb-8" style="gap: 6px">
        <el-input v-model="compareBase" size="small" :placeholder="t('git.compareBase')" style="width: 220px" @keyup.enter="loadCompareDiff" />
        <el-input v-model="compareHead" size="small" :placeholder="t('git.compareHead')" style="width: 220px" @keyup.enter="loadCompareDiff" />
        <el-button size="small" :loading="!!ws?.diffLoading" @click="loadCompareDiff"><el-icon><Operation /></el-icon><span>{{ t('git.compareAction') }}</span></el-button>
      </div>
      <div class="gm-flex-wrap gm-flex gm-mb-8">
        <el-button size="small" :type="currentDiffMode === 'worktree' ? 'primary' : undefined" @click="showWorktreeDiff">{{ t('git.diffWorktree') }}</el-button>
        <el-button size="small" :type="currentDiffMode === 'staged' ? 'primary' : undefined" @click="showStagedDiff">{{ t('git.diffStaged') }}</el-button>
      </div>
      <template v-if="currentDiffMode === 'commit'">
        <div class="gm-flex-between gm-mb-8" style="gap: 8px; flex-wrap: wrap">
          <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.historyFileList') }}（{{ commitFiles.length }}）</span>
          <div class="gm-flex-wrap gm-flex" style="gap: 4px">
            <el-button size="small" :loading="!!ws?.busy" @click="revertCommit(currentDiffSha)">{{ t('git.revert') }}</el-button>
            <el-button size="small" :loading="!!ws?.busy" @click="cherryPickCommit(currentDiffSha)">{{ t('git.cherryPick') }}</el-button>
            <el-dropdown trigger="click" @command="(mode: string) => onResetCommand(currentDiffSha, mode)">
              <el-button size="small" :loading="!!ws?.busy"><el-icon><Operation /></el-icon><span>{{ t('git.reset') }}</span></el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="soft">{{ t('git.resetSoft') }}</el-dropdown-item>
                  <el-dropdown-item command="mixed">{{ t('git.resetMixed') }}</el-dropdown-item>
                  <el-dropdown-item command="hard">{{ t('git.resetHard') }}</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
        <div v-if="commitFiles.length" class="gm-commit-files gm-mb-8">
          <div v-for="file in commitFiles" :key="file.status + ':' + file.path" class="gm-commit-file-row" :class="{ active: currentDiffFile === file.path }">
            <button type="button" class="gm-commit-file-main" @click="viewCommitFile(currentDiffSha, file.path)">
              <span class="gm-chip" :class="stashFileBadgeClass(file.status)">{{ file.status }}</span>
              <span class="gm-mono gm-small gm-break">{{ file.path }}<span v-if="file.origPath" class="gm-tertiary"> ← {{ file.origPath }}</span></span>
            </button>
            <div class="gm-flex" style="gap: 2px; flex-shrink: 0">
              <el-button size="small" text @click="viewFileHistory(file.path)">{{ t('git.historyFileHistory') }}</el-button>
              <el-button size="small" text @click="openBlame(file.path)">{{ t('git.historyBlame') }}</el-button>
            </div>
          </div>
        </div>
        <div v-if="currentDiffFile" class="gm-flex-wrap gm-flex gm-small gm-tertiary gm-mb-8" style="gap: 4px; align-items: center">
          <span class="gm-mono gm-break">{{ currentDiffFile }}</span>
          <el-button size="small" text type="primary" @click="showFullCommitDiff">{{ t('git.historyViewAll') }}</el-button>
        </div>
      </template>
      <div v-if="ws?.diffLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
      <HunkDiffView
        v-else-if="ws?.diffText && (currentDiffMode === 'worktree' || currentDiffMode === 'staged')"
        :patch="ws.diffText"
        :mode="currentDiffMode"
        :busy="!!ws?.busy"
        max-height="70vh"
        @action="onHunkAction"
      />
      <DiffView v-else-if="ws?.diffText" :patch="ws.diffText" />
      <div v-else class="gm-empty" style="padding: 16px">{{ t('git.noDiff') }}</div>
    </div>

    <!-- 高级 -->
    <div v-else-if="section === 'advanced'" class="gm-card">
      <div class="gm-card-title">{{ t('git.advancedTitle') }}</div>
      <div class="gm-flex-between gm-mb-8" style="align-items: center">
        <span class="gm-small gm-muted">{{ t('git.remotes') }}</span>
        <el-button size="small" @click="openAddRemoteDialog"><el-icon><Plus /></el-icon><span>{{ t('git.addRemote') }}</span></el-button>
      </div>
      <div v-if="!remotes.length" class="gm-small gm-muted">{{ t('common.noData') }}</div>
      <div v-else class="gm-flex-col" style="gap: 6px">
        <div v-for="remote in remotes" :key="remote.name" class="gm-list-row" style="padding: 8px 10px; align-items: center; flex-wrap: wrap">
          <span class="gm-chip">{{ remote.name }}</span>
          <span class="gm-grow gm-mono gm-small gm-break" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ remote.url }}</span>
          <div class="gm-flex" style="gap: 4px">
            <el-button size="small" @click="openRemoteDialog(remote)">{{ t('git.updateRemote') }}</el-button>
            <el-button size="small" type="danger" plain :title="t('git.removeRemote')" :aria-label="t('git.removeRemote')" @click="removeRemote(remote)"><el-icon><Delete /></el-icon></el-button>
          </div>
        </div>
      </div>
      <div class="gm-divider" />
      <div class="gm-flex-wrap gm-flex">
        <el-button :loading="!!ws?.outputLoading" @click="runGc">{{ t('git.gc') }}</el-button>
        <el-button :loading="!!ws?.outputLoading" @click="runFsck">{{ t('git.fsck') }}</el-button>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('git.envHint') }}</div>
    </div>

    <!-- 输出 -->
    <div v-if="ws?.output" class="gm-card" style="padding: 10px 12px">
      <div class="gm-flex-between">
        <span class="gm-small gm-tertiary">{{ t('git.output') }} · {{ ws.outputLabel || '' }}</span>
        <span v-if="ws.busy" class="gm-chip primary">{{ t('git.working') }}</span>
      </div>
      <pre class="gm-mono gm-small" style="margin: 6px 0 0; white-space: pre-wrap; word-break: break-word; max-height: 200px; overflow: auto">{{ ws.output }}</pre>
    </div>

    <!-- 删除分支 -->
    <el-dialog v-model="deleteBranchDialog" :title="t('git.deleteBranch')" width="440px">
      <p style="margin-top: 0">{{ t('git.deleteBranchConfirm', { branch: deleteBranchTarget }) }}</p>
      <div class="gm-small gm-muted gm-mb-8">{{ t('git.deleteBranchImpact') }}</div>
      <el-checkbox v-model="deleteBranchForce">{{ t('git.forceDelete') }}</el-checkbox>
      <template #footer>
        <el-button @click="deleteBranchDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" @click="confirmDeleteBranch">{{ t('common.delete') }}</el-button>
      </template>
    </el-dialog>

    <!-- 修改远端 -->
    <el-dialog v-model="remoteDialog" :title="t('git.setRemoteUrlTitle')" width="480px">
      <el-form label-position="top" @submit.prevent="saveRemote">
        <el-form-item :label="t('git.remoteName')"><el-input v-model="remoteForm.name" readonly /></el-form-item>
        <el-form-item :label="t('git.remoteUrl')" required><el-input v-model="remoteForm.url" :placeholder="t('git.remoteUrlPlaceholder')" /></el-form-item>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="remoteDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" native-type="submit">{{ t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 储藏修改 -->
    <el-dialog v-model="stashDialog" :title="t('git.stashPushTitle')" width="560px">
      <el-form label-position="top" @submit.prevent="submitStash">
        <el-form-item :label="t('git.stashMessage')">
          <el-input v-model="stashForm.message" :placeholder="t('git.stashMessagePlaceholder')" maxlength="200" show-word-limit />
        </el-form-item>
        <div class="gm-flex-between gm-mb-8" style="gap: 8px; align-items: center">
          <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.stashSelectFiles') }}（{{ stashSelection.length }}/{{ files.length }}）</span>
          <el-button text size="small" :disabled="!files.length" @click="toggleAllStashFiles">{{ allStashFilesSelected ? t('common.none') : t('common.all') }}</el-button>
        </div>
        <div v-if="!files.length" class="gm-small gm-muted gm-mb-8">{{ t('git.noFiles') }}</div>
        <div v-else class="gm-stash-select-list gm-mb-8">
          <div v-for="file in files" :key="file.path" class="gm-stash-select-row">
            <el-checkbox :model-value="stashSelection.includes(file.path)" @update:model-value="(v: any) => toggleStashFile(file.path, !!v)" />
            <span class="gm-chip" :class="fileBadgeClass(file)">{{ fileBadge(file) }}</span>
            <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mb-12">{{ t('git.stashSelectionHint') }}</div>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="stashDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="!!ws?.busy" native-type="submit">{{ t('git.stashPush') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 新建标签 -->
    <el-dialog v-model="tagDialog" :title="t('git.tagCreateTitle')" width="480px">
      <el-form label-position="top" @submit.prevent="submitTag">
        <el-form-item :label="t('git.tagName')" required>
          <el-input v-model="tagForm.name" :placeholder="t('git.tagNamePlaceholder')" maxlength="120" />
        </el-form-item>
        <el-form-item :label="t('git.tagTarget')">
          <el-input v-model="tagForm.ref" placeholder="HEAD / main / commit SHA" />
        </el-form-item>
        <el-form-item :label="t('git.tagMessage')">
          <el-input v-model="tagForm.message" type="textarea" :rows="2" maxlength="500" show-word-limit />
        </el-form-item>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="tagDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="!!ws?.busy" native-type="submit">{{ t('git.tagCreate') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 添加远端 -->
    <el-dialog v-model="remoteAddDialog" :title="t('git.addRemoteTitle')" width="480px">
      <el-form label-position="top" @submit.prevent="submitAddRemote">
        <el-form-item :label="t('git.remoteName')" required>
          <el-input v-model="remoteAddForm.name" :placeholder="t('git.remoteNamePlaceholder')" maxlength="80" />
        </el-form-item>
        <el-form-item :label="t('git.remoteUrl')" required>
          <el-input v-model="remoteAddForm.url" :placeholder="t('git.remoteUrlPlaceholder')" />
        </el-form-item>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="remoteAddDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="!!ws?.busy" native-type="submit">{{ t('git.addRemote') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 忽略文件/目录 -->
    <el-dialog v-model="ignoreDialog" :title="t('git.ignoreTitle')" width="560px">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('git.ignoreDesc') }}</p>
      <div class="gm-mono gm-small gm-break gm-mb-12">{{ ignoreTarget }}</div>
      <el-form label-position="top" @submit.prevent="submitIgnore">
        <el-form-item :label="t('git.ignoreTarget')">
          <el-radio-group v-model="ignoreForm.directory" class="gm-flex-col" style="align-items: flex-start; gap: 6px">
            <el-radio :value="false">{{ t('git.ignoreTargetFile', { path: ignoreTarget }) }}</el-radio>
            <el-radio :value="true" :disabled="!ignoreDir">{{ t('git.ignoreTargetDir', { dir: ignoreDir }) }}</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item :label="t('git.ignoreScope')">
          <el-radio-group v-model="ignoreForm.local" class="gm-flex-col" style="align-items: flex-start; gap: 6px">
            <el-radio :value="false">{{ t('git.ignoreScopeGitignore') }}</el-radio>
            <el-radio :value="true">{{ t('git.ignoreScopeLocal') }}</el-radio>
          </el-radio-group>
        </el-form-item>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="ignoreDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="!!ws?.busy" native-type="submit">{{ t('git.ignore') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 已忽略文件 -->
    <el-dialog v-model="ignoredDialog" :title="t('git.ignoredTitle')" width="620px">
      <div class="gm-small gm-tertiary gm-mb-8">{{ t('git.ignoredHint') }}</div>
      <div v-if="ws?.ignoredLoading" class="gm-small gm-muted" style="padding: 16px 0">{{ t('common.loading') }}</div>
      <div v-else-if="!ignoredFiles.length" class="gm-empty" style="padding: 20px">{{ t('git.ignoredEmpty') }}</div>
      <div v-else class="gm-ignored-list">
        <div v-for="item in ignoredFiles" :key="item" class="gm-mono gm-small gm-break" style="padding: 3px 0">{{ item }}</div>
      </div>
      <template #footer>
        <el-button @click="ignoredDialog = false">{{ t('common.close') }}</el-button>
      </template>
    </el-dialog>

    <!-- Blame 逐行追溯 -->
    <el-dialog v-model="blameDialog" :title="t('git.blameTitle')" width="min(1000px, 96vw)" top="5vh" append-to-body>
      <div class="gm-flex-wrap gm-flex gm-small gm-muted gm-mb-8" style="gap: 6px; align-items: center">
        <span class="gm-mono gm-break">{{ blameTarget.file }}</span>
        <span v-if="blameTarget.sha" class="gm-chip">{{ shortSha(blameTarget.sha) }}</span>
      </div>
      <div v-if="ws?.blameLoading" class="gm-small gm-muted" style="padding: 20px 0">{{ t('git.blameLoading') }}</div>
      <div v-else-if="!ws?.blame || !ws.blame.lines.length" class="gm-empty" style="padding: 20px">{{ t('git.blameEmpty') }}</div>
      <template v-else>
        <div v-if="ws.blame.truncated" class="gm-small gm-tertiary gm-mb-8">{{ t('git.blameTruncated') }}</div>
        <div class="gm-blame-table-wrap">
          <table class="gm-blame-table">
            <thead>
              <tr>
                <th>{{ t('git.blameHeaderLine') }}</th>
                <th>{{ t('git.blameHeaderCommit') }}</th>
                <th>{{ t('git.blameHeaderAuthor') }}</th>
                <th>{{ t('git.blameHeaderDate') }}</th>
                <th>{{ t('git.blameHeaderContent') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="line in ws.blame.lines" :key="line.line">
                <td class="num">{{ line.line }}</td>
                <td class="gm-mono">{{ line.sha.startsWith('00000000') ? '—' : shortSha(line.sha) }}</td>
                <td class="author" :title="line.author">{{ line.author || '—' }}</td>
                <td class="date">{{ blameDate(line.time) }}</td>
                <td class="content">{{ line.content || ' ' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
      <template #footer>
        <el-button @click="blameDialog = false">{{ t('common.close') }}</el-button>
      </template>
    </el-dialog>

    <LocalFilePreviewDialog v-model="contentVisible" :repo-path="repo?.localPath || ''" :file-path="contentPath" />
  </div>
</template>

<style scoped>
.gm-file-group {
  padding: 10px;
  border: 1px dashed var(--gm-border-strong);
  border-radius: var(--gm-radius);
  background: var(--gm-surface-2);
}
.gm-file-group-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--gm-text);
  font: inherit;
  cursor: pointer;
  min-width: 0;
}
.gm-file-group-name {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 240px;
}

.gm-stash-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.gm-stash-files {
  margin-left: 18px;
  padding: 8px 10px;
  border-left: 2px solid var(--gm-primary);
  background: var(--gm-surface-2);
  border-radius: 0 var(--gm-radius) var(--gm-radius) 0;
}
.gm-stash-file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 2px 0;
}
.gm-stash-select-list {
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  padding: 4px 8px;
}
.gm-stash-select-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 0;
}

.gm-op-banner {
  padding: 10px 12px;
  border: 1px solid var(--gm-warning);
  border-radius: var(--gm-radius);
  background: var(--gm-surface-2);
}
.gm-commit-files {
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  max-height: 220px;
  overflow: auto;
  background: var(--gm-surface);
}
.gm-commit-file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--gm-border);
  flex-wrap: wrap;
}
.gm-commit-file-row:last-child {
  border-bottom: none;
}
.gm-commit-file-row.active {
  background: var(--gm-primary-soft);
}
.gm-commit-file-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  padding: 2px 0;
}
.gm-ignored-list {
  max-height: 50vh;
  overflow: auto;
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  padding: 8px 10px;
  background: var(--gm-surface);
}
.gm-blame-table-wrap {
  max-height: 65vh;
  overflow: auto;
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
}
.gm-blame-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.gm-blame-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--gm-surface-2);
  text-align: left;
  padding: 6px 8px;
  border-bottom: 1px solid var(--gm-border);
}
.gm-blame-table td {
  padding: 3px 8px;
  border-bottom: 1px solid var(--gm-border);
  vertical-align: top;
}
.gm-blame-table td.num {
  text-align: right;
  color: var(--gm-text-tertiary);
}
.gm-blame-table td.author,
.gm-blame-table td.date {
  white-space: nowrap;
}
.gm-blame-table td.content {
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
