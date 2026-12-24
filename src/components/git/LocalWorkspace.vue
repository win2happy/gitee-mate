<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, FolderOpened, ArrowDown, ArrowUp, Plus, Delete, Switch, View, Warning, Connection, Clock, Files } from '@element-plus/icons-vue'
import type { GitFileStatus } from '@/shared/types'
import { formatRelative, shortSha } from '@/shared/format'
import { useLocalGitStore } from '@/stores/localGit'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { isDesktop } from '@/platform/types'
import { openLocalPath } from '@/platform/git'
import DiffView from '@/components/common/DiffView.vue'
import StateBlock from '@/components/common/StateBlock.vue'

const props = defineProps<{ repoId: string }>()

const { t } = useI18n()
const git = useLocalGitStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()

const desktop = isDesktop()
const repo = computed(() => git.localRepos.find((r) => r.id === props.repoId) || null)
const ws = computed(() => git.workspaces[props.repoId] || null)

type Section = 'changes' | 'branches' | 'history' | 'diff' | 'advanced'
const section = ref<Section>('changes')
const selectedPaths = ref<string[]>([])
const commitMessage = ref('')
const currentDiffMode = ref<'worktree' | 'staged' | 'commit'>('worktree')
const currentDiffSha = ref('')
const showGraph = ref(false)

const deleteBranchDialog = ref(false)
const deleteBranchTarget = ref('')
const deleteBranchForce = ref(false)
const remoteDialog = ref(false)
const remoteForm = reactive({ name: '', url: '' })

const files = computed<GitFileStatus[]>(() => ws.value?.status?.files ?? [])
const stagedFiles = computed(() => files.value.filter((f) => f.staged))
const unstagedFiles = computed(() => files.value.filter((f) => !f.staged && !f.untracked && !f.conflicted))
const untrackedFiles = computed(() => files.value.filter((f) => f.untracked))
const conflictedFiles = computed(() => files.value.filter((f) => f.conflicted))
const status = computed(() => ws.value?.status)
const branches = computed(() => ws.value?.branches ?? [])
const commits = computed(() => ws.value?.commits ?? [])
const remotes = computed(() => ws.value?.remotes ?? [])
const dirty = computed(() => !!status.value?.dirty)

const sectionTabs = computed<Array<{ key: Section; label: string }>>(() => [
  { key: 'changes', label: t('git.workspace') },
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
  if (!commitMessage.value.trim()) {
    ui.warn(t('git.commitNeedMessage'))
    return
  }
  if (!stagedFiles.value.length) {
    ui.warn(t('git.commitNeedStaged'))
    return
  }
  await runAction(async () => {
    await git.commit(props.repoId, commitMessage.value.trim())
    commitMessage.value = ''
    selectedPaths.value = []
  }, t('git.commitSuccess'))
}

async function viewFileDiff(file: GitFileStatus) {
  section.value = 'diff'
  currentDiffMode.value = file.staged && !file.unstaged ? 'staged' : 'worktree'
  await runAction(() => git.loadDiff(props.repoId, currentDiffMode.value, { file: file.path }))
}

async function showStagedDiff() {
  currentDiffMode.value = 'staged'
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'staged'))
}

async function showWorktreeDiff() {
  currentDiffMode.value = 'worktree'
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'worktree'))
}

async function viewCommit(sha: string) {
  currentDiffMode.value = 'commit'
  currentDiffSha.value = sha
  section.value = 'diff'
  await runAction(() => git.loadDiff(props.repoId, 'commit', { sha }))
}

async function refreshDiff() {
  if (currentDiffMode.value === 'commit') await runAction(() => git.loadDiff(props.repoId, 'commit', { sha: currentDiffSha.value }))
  else await runAction(() => git.loadDiff(props.repoId, currentDiffMode.value))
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

watch(
  () => props.repoId,
  async (id) => {
    selectedPaths.value = []
    commitMessage.value = ''
    section.value = 'changes'
    showGraph.value = false
    if (id && desktop) await git.refreshWorkspace(id)
  },
  { immediate: true },
)

watch(files, (list) => {
  const existing = new Set(list.map((f) => f.path))
  selectedPaths.value = selectedPaths.value.filter((p) => existing.has(p))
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
        <div class="gm-flex" style="gap: 6px">
          <el-button size="small" :loading="ws?.statusLoading" @click="refresh"><el-icon><Refresh /></el-icon><span>{{ t('git.refreshStatus') }}</span></el-button>
          <el-button size="small" @click="openFolder"><el-icon><FolderOpened /></el-icon><span>{{ t('git.openFolder') }}</span></el-button>
        </div>
      </div>
      <el-alert v-if="ws?.statusError" type="error" :title="ws.statusError" :closable="false" show-icon class="gm-mt-8" />
    </div>

    <div class="gm-card gm-card-flush">
      <div class="gm-tabs" style="padding: 0 8px">
        <button v-for="tab in sectionTabs" :key="tab.key" class="gm-tab" :class="{ active: section === tab.key }" @click="section = tab.key">
          {{ tab.label }}
          <span v-if="tab.key === 'changes' && files.length" class="gm-chip" style="padding: 0 6px">{{ files.length }}</span>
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
        </div>
      </div>

      <div v-if="ws?.statusLoading && !status" class="gm-small gm-muted">{{ t('common.loading') }}</div>
      <div v-else-if="status && !files.length" class="gm-empty" style="padding: 16px">
        <el-icon class="gm-empty-icon"><Files /></el-icon>
        <p style="margin: 0">{{ t('git.noFiles') }}</p>
      </div>
      <div v-else class="gm-flex-col" style="gap: 12px">
        <!-- 冲突 -->
        <div v-if="conflictedFiles.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small" style="color: var(--gm-danger); font-weight: 600">{{ t('git.conflictedTitle') }}（{{ conflictedFiles.length }}）</span>
            <el-button text size="small" @click="selectGroup(conflictedFiles)">{{ isAllSelected(conflictedFiles) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in conflictedFiles" :key="'c-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip danger">{{ file.indexStatus }}{{ file.workStatus }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
              <el-button size="small" @click="viewFileDiff(file)">{{ t('git.viewDiff') }}</el-button>
              <el-button size="small" @click="stageSingle(file)">{{ t('git.stage') }}</el-button>
            </div>
          </div>
        </div>

        <!-- 已暂存 -->
        <div v-if="stagedFiles.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.stagedTitle') }}（{{ stagedFiles.length }}）</span>
            <el-button text size="small" @click="selectGroup(stagedFiles)">{{ isAllSelected(stagedFiles) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in stagedFiles" :key="'s-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip success">{{ file.indexStatus }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}<span v-if="file.origPath" class="gm-tertiary"> ← {{ file.origPath }}</span></span>
              <el-button size="small" @click="unstageSingle(file)">{{ t('git.unstage') }}</el-button>
            </div>
          </div>
        </div>

        <!-- 未暂存 -->
        <div v-if="unstagedFiles.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.modifiedTitle') }}（{{ unstagedFiles.length }}）</span>
            <el-button text size="small" @click="selectGroup(unstagedFiles)">{{ isAllSelected(unstagedFiles) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in unstagedFiles" :key="'m-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip warning">{{ file.workStatus }}</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
              <el-button size="small" @click="viewFileDiff(file)">{{ t('git.viewDiff') }}</el-button>
              <el-button size="small" @click="stageSingle(file)">{{ t('git.stage') }}</el-button>
              <el-button size="small" type="danger" plain @click="discardSingle(file)">{{ t('git.discard') }}</el-button>
            </div>
          </div>
        </div>

        <!-- 未跟踪 -->
        <div v-if="untrackedFiles.length">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted" style="font-weight: 600">{{ t('git.untrackedTitle') }}（{{ untrackedFiles.length }}）</span>
            <el-button text size="small" @click="selectGroup(untrackedFiles)">{{ isAllSelected(untrackedFiles) ? t('common.none') : t('common.all') }}</el-button>
          </div>
          <div class="gm-list" style="gap: 6px">
            <div v-for="file in untrackedFiles" :key="'u-' + file.path" class="gm-list-row" style="padding: 6px 10px; align-items: center">
              <el-checkbox :model-value="selectedPaths.includes(file.path)" @update:model-value="(v: any) => toggleSelect(file.path, !!v)" />
              <span class="gm-chip">??</span>
              <span class="gm-grow gm-mono gm-small gm-break">{{ file.path }}</span>
              <el-button size="small" @click="stageSingle(file)">{{ t('git.stage') }}</el-button>
              <el-button size="small" type="danger" plain @click="discardSingle(file)">{{ t('git.discard') }}</el-button>
            </div>
          </div>
        </div>
      </div>

      <div class="gm-divider" />
      <div class="gm-card-title" style="margin-bottom: 8px">{{ t('git.commitPanel') }}</div>
      <el-input v-model="commitMessage" type="textarea" :rows="3" :placeholder="t('git.commitMessagePlaceholder')" maxlength="500" show-word-limit />
      <div class="gm-flex-wrap gm-flex gm-mt-8">
        <el-button type="primary" :loading="!!ws?.busy" :disabled="!stagedFiles.length || !commitMessage.trim()" @click="submitCommit">{{ t('git.commit') }}（{{ stagedFiles.length }}）</el-button>
        <span class="gm-small gm-tertiary">{{ stagedFiles.length ? t('git.statusSummary', { staged: stagedFiles.length, modified: unstagedFiles.length, untracked: untrackedFiles.length, conflicted: conflictedFiles.length }) : t('git.commitNeedStaged') }}</span>
      </div>
      <el-alert v-if="status?.conflicted" type="warning" :closable="false" show-icon :title="t('git.conflictHint')" class="gm-mt-8" />
      <el-alert v-if="conflictedFiles.length" type="warning" :closable="false" show-icon :title="t('git.conflictHint')" class="gm-mt-8" />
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
          <div v-for="branch in branches" :key="branch.name" class="gm-list-row" style="align-items: center; padding: 8px 10px">
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <span style="font-weight: 600">{{ branch.name }}</span>
                <span v-if="branch.current" class="gm-chip primary">{{ t('git.currentBranch') }}</span>
                <span v-if="branch.upstream" class="gm-chip">→ {{ branch.upstream }}</span>
              </div>
              <div class="gm-small gm-muted gm-ellipsis gm-mt-8" :title="branch.subject">{{ shortSha(branch.commitSha) }} · {{ branch.subject || t('common.noData') }}</div>
            </div>
            <div class="gm-flex-wrap gm-flex" style="gap: 4px">
              <el-button v-if="!branch.current" size="small" @click="checkoutBranch(branch.name)"><el-icon><Switch /></el-icon><span>{{ t('git.switchBranch') }}</span></el-button>
              <el-button v-if="!branch.current" size="small" :loading="!!ws?.busy" @click="mergeInto(branch.name)">{{ t('git.mergeBranch') }}</el-button>
              <el-button v-if="!branch.current" size="small" :loading="!!ws?.busy" @click="rebaseOnto(branch.name)">{{ t('git.rebaseBranch') }}</el-button>
              <el-button v-if="!branch.current" size="small" type="danger" plain @click="openDeleteBranch(branch.name)"><el-icon><Delete /></el-icon></el-button>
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
          <el-button size="small" @click="git.refreshCommits(repoId)"><el-icon><Refresh /></el-icon></el-button>
          <el-button size="small" :loading="!!ws?.graphLoading" @click="loadGraph()">{{ showGraph ? t('common.collapse') : t('git.graphToggle') }}</el-button>
        </div>
      </div>
      <div v-if="showGraph" class="gm-code-view gm-mb-12">
        <div class="gm-code-body" style="max-height: 280px">
          <pre style="margin: 0; padding: 10px; font-size: 12px">{{ ws?.graphText || t('common.noData') }}</pre>
        </div>
      </div>
      <StateBlock :loading="!!ws?.commitsLoading && !commits.length" :empty="!ws?.commitsLoading && !commits.length" :empty-text="t('git.historyEmpty')">
        <div class="gm-list">
          <div v-for="commit in commits" :key="commit.sha" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="viewCommit(commit.sha)" @keydown.enter="viewCommit(commit.sha)">
            <div class="gm-grow" style="min-width: 0">
              <div style="font-weight: 500; word-break: break-word">{{ commit.subject }}</div>
              <div class="gm-flex-wrap gm-flex gm-small gm-muted gm-mt-8" style="gap: 4px 10px">
                <span class="gm-mono">{{ shortSha(commit.sha) }}</span>
                <span>{{ commit.authorName }}</span>
                <span>{{ formatRelative(commit.date, settingsStore.locale) }}</span>
                <span v-if="commit.refs" class="gm-chip primary gm-small">{{ commit.refs }}</span>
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
        <span>{{ ws?.diffLabel || t('git.diff') }}<template v-if="currentDiffMode === 'commit'"> · {{ shortSha(currentDiffSha) }}</template></span>
        <el-button size="small" :loading="!!ws?.diffLoading" @click="refreshDiff"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
      </div>
      <div class="gm-flex-wrap gm-flex gm-mb-8">
        <el-button size="small" :type="currentDiffMode === 'worktree' ? 'primary' : undefined" @click="showWorktreeDiff">{{ t('git.diffWorktree') }}</el-button>
        <el-button size="small" :type="currentDiffMode === 'staged' ? 'primary' : undefined" @click="showStagedDiff">{{ t('git.diffStaged') }}</el-button>
      </div>
      <div v-if="ws?.diffLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
      <DiffView v-else-if="ws?.diffText" :patch="ws.diffText" />
      <div v-else class="gm-empty" style="padding: 16px">{{ t('git.noDiff') }}</div>
    </div>

    <!-- 高级 -->
    <div v-else-if="section === 'advanced'" class="gm-card">
      <div class="gm-card-title">{{ t('git.advancedTitle') }}</div>
      <div class="gm-small gm-muted gm-mb-8">{{ t('git.remotes') }}</div>
      <div v-if="!remotes.length" class="gm-small gm-muted">{{ t('common.noData') }}</div>
      <div v-else class="gm-flex-col" style="gap: 6px">
        <div v-for="remote in remotes" :key="remote.name" class="gm-list-row" style="padding: 8px 10px; align-items: center">
          <span class="gm-chip">{{ remote.name }}</span>
          <span class="gm-grow gm-mono gm-small gm-break" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ remote.url }}</span>
          <el-button size="small" @click="openRemoteDialog(remote)">{{ t('git.updateRemote') }}</el-button>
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
  </div>
</template>
