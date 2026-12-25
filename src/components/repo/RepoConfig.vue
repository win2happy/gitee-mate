<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Plus, Delete, Edit, Lock, Unlock, Warning, Link, Setting, User, Connection } from '@element-plus/icons-vue'
import type { Branch, Collaborator, Repo, Webhook } from '@/shared/types'
import { formatDateTime, formatRelative, normalizeHexColor } from '@/shared/format'
import {
  addOrUpdateCollaborator,
  createBranchRule,
  createHook,
  deleteBranchRule,
  deleteHook,
  deleteRepo,
  fetchBranches,
  fetchCollaborators,
  fetchHooks,
  removeBranchProtection,
  removeCollaborator,
  setBranchProtection,
  testHook,
  updateBranchRule,
  updateHook,
  updateRepo,
} from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { invalidateCache } from '@/storage/cache'
import StateBlock from '@/components/common/StateBlock.vue'

const props = defineProps<{
  owner: string
  repoName: string
  repoInfo: Repo
  canAdmin: boolean
}>()
const emit = defineEmits<{ (e: 'updated'): void; (e: 'deleted'): void }>()

const { t } = useI18n()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()
const logStore = useLogStore()

const fullName = computed(() => `${props.owner}/${props.repoName}`)
const accountId = computed(() => accountStore.currentAccountId)

type Section = 'members' | 'protection' | 'webhooks' | 'basic'
const section = ref<Section>('members')

function errText(err: unknown): string {
  const apiError = toGiteeApiError(err)
  return `${t(`error.${apiError.code}`)}${apiError.message ? `：${apiError.message}` : ''}`
}

async function confirmDanger(message: string, title: string, confirmText?: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, title, {
      type: 'warning',
      confirmButtonText: confirmText || t('common.confirm'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
    return true
  } catch {
    return false
  }
}

/* ============ 协作者 ============ */
const members = ref<Collaborator[]>([])
const membersLoading = ref(false)
const membersError = ref('')
const memberDialog = ref(false)
const memberMode = ref<'add' | 'edit'>('add')
const memberSubmitting = ref(false)
const memberError = ref('')
const memberForm = reactive({ username: '', permission: 'push' as 'pull' | 'push' | 'admin' })
const permBusy = ref('')

async function loadMembers() {
  if (!accountId.value) return
  membersLoading.value = true
  membersError.value = ''
  try {
    const result = await fetchCollaborators(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100 })
    members.value = result.items
  } catch (err) {
    membersError.value = errText(err)
    members.value = []
  } finally {
    membersLoading.value = false
  }
}

function openAddMember() {
  memberMode.value = 'add'
  memberForm.username = ''
  memberForm.permission = 'push'
  memberError.value = ''
  memberDialog.value = true
}

function openEditMember(member: Collaborator) {
  memberMode.value = 'edit'
  memberForm.username = member.login
  memberForm.permission = ((member.permission as 'pull' | 'push' | 'admin') || 'push')
  memberError.value = ''
  memberDialog.value = true
}

async function submitMember() {
  if (!accountId.value || memberSubmitting.value) return
  memberError.value = ''
  if (!memberForm.username.trim()) {
    memberError.value = t('cfg.usernameRequired')
    return
  }
  memberSubmitting.value = true
  try {
    await addOrUpdateCollaborator(accountId.value, props.owner, props.repoName, memberForm.username.trim(), memberForm.permission)
    ui.success(memberMode.value === 'add' ? t('cfg.addSuccess') : t('cfg.updateSuccess'))
    await logStore.logOperation({
      module: 'repo',
      action: memberMode.value === 'add' ? 'collaborator.add' : 'collaborator.permission',
      result: 'success',
      message: `${memberMode.value === 'add' ? '添加' : '修改'}协作者 ${fullName.value}@${memberForm.username.trim()}（${memberForm.permission}）`,
      accountId: accountId.value,
    })
    memberDialog.value = false
    await loadMembers()
  } catch (err) {
    memberError.value = errText(err)
  } finally {
    memberSubmitting.value = false
  }
}

async function updateMemberPermission(member: Collaborator, permission: 'pull' | 'push' | 'admin') {
  if (!accountId.value || !member.permission) return
  permBusy.value = member.login
  try {
    await addOrUpdateCollaborator(accountId.value, props.owner, props.repoName, member.login, permission)
    member.permission = permission
    ui.success(t('cfg.permissionUpdated'))
  } catch (err) {
    ui.error(errText(err))
  } finally {
    permBusy.value = ''
  }
}

async function removeMember(member: Collaborator) {
  if (!accountId.value) return
  if (!(await confirmDanger(t('cfg.removeConfirm', { login: member.login }), t('cfg.remove')))) return
  try {
    await removeCollaborator(accountId.value, props.owner, props.repoName, member.login)
    ui.success(t('cfg.removeSuccess'))
    await loadMembers()
  } catch (err) {
    ui.error(errText(err))
  }
}

function permissionLabel(permission?: string): string {
  if (permission === 'admin') return t('cfg.permissionAdmin')
  if (permission === 'push') return t('cfg.permissionPush')
  if (permission === 'pull') return t('cfg.permissionPull')
  return t('common.noData')
}

/* ============ 分支保护 ============ */
const branches = ref<Branch[]>([])
const branchesLoading = ref(false)
const branchesError = ref('')
const protectBusy = ref('')

async function loadBranches() {
  if (!accountId.value) return
  branchesLoading.value = true
  branchesError.value = ''
  try {
    const result = await fetchBranches(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100, defaultBranch: props.repoInfo.defaultBranch })
    branches.value = result.items
  } catch (err) {
    branchesError.value = errText(err)
    branches.value = []
  } finally {
    branchesLoading.value = false
  }
}

async function toggleProtect(branch: Branch) {
  if (!accountId.value) return
  const action = branch.protected ? '取消保护' : '设为保护'
  if (!(await confirmDanger(`${action}分支 ${branch.name}？`, t('cfg.branchProtection'), t('common.confirm')))) return
  protectBusy.value = branch.name
  try {
    if (branch.protected) await removeBranchProtection(accountId.value, props.owner, props.repoName, branch.name)
    else await setBranchProtection(accountId.value, props.owner, props.repoName, branch.name)
    ui.success(branch.protected ? t('cfg.unprotectSuccess') : t('cfg.protectSuccess'))
    await logStore.logOperation({ module: 'repo', action: branch.protected ? 'branch.unprotect' : 'branch.protect', result: 'success', message: `${action}：${fullName.value}@${branch.name}`, accountId: accountId.value })
    await loadBranches()
  } catch (err) {
    ui.error(errText(err))
  } finally {
    protectBusy.value = ''
  }
}

const ruleDialog = ref(false)
const ruleMode = ref<'create' | 'edit' | 'delete'>('create')
const ruleSubmitting = ref(false)
const ruleError = ref('')
const ruleForm = reactive({
  wildcard: '',
  newWildcard: '',
  pusher: 'developer',
  merger: 'developer',
  mode: 'standard' as 'standard' | 'review',
  escapeList: '',
})

function openRuleDialog(mode: 'create' | 'edit' | 'delete') {
  ruleMode.value = mode
  ruleForm.wildcard = ''
  ruleForm.newWildcard = ''
  ruleForm.pusher = 'developer'
  ruleForm.merger = 'developer'
  ruleForm.mode = 'standard'
  ruleForm.escapeList = ''
  ruleError.value = ''
  ruleDialog.value = true
}

async function submitRule() {
  if (!accountId.value || ruleSubmitting.value) return
  ruleError.value = ''
  if (!ruleForm.wildcard.trim()) {
    ruleError.value = t('cfg.wildcardRequired')
    return
  }
  if (ruleMode.value !== 'delete' && (!ruleForm.pusher.trim() || !ruleForm.merger.trim())) {
    ruleError.value = t('cfg.pusherRequired')
    return
  }
  ruleSubmitting.value = true
  try {
    if (ruleMode.value === 'create') {
      await createBranchRule(accountId.value, props.owner, props.repoName, {
        wildcard: ruleForm.wildcard.trim(),
        pusher: ruleForm.pusher.trim(),
        merger: ruleForm.merger.trim(),
        mode: ruleForm.mode,
        escapeList: ruleForm.escapeList.split(',').map((v) => v.trim()).filter(Boolean),
      })
      ui.success(t('cfg.ruleCreateSuccess'))
    } else if (ruleMode.value === 'edit') {
      await updateBranchRule(accountId.value, props.owner, props.repoName, {
        wildcard: ruleForm.wildcard.trim(),
        newWildcard: ruleForm.newWildcard.trim() || undefined,
        pusher: ruleForm.pusher.trim(),
        merger: ruleForm.merger.trim(),
        mode: ruleForm.mode,
        escapeList: ruleForm.escapeList.split(',').map((v) => v.trim()).filter(Boolean),
      })
      ui.success(t('cfg.ruleUpdateSuccess'))
    } else {
      await deleteBranchRule(accountId.value, props.owner, props.repoName, ruleForm.wildcard.trim())
      ui.success(t('cfg.ruleDeleteSuccess'))
    }
    ruleDialog.value = false
    await loadBranches()
  } catch (err) {
    ruleError.value = errText(err)
  } finally {
    ruleSubmitting.value = false
  }
}

/* ============ Webhook ============ */
const hooks = ref<Webhook[]>([])
const hooksLoading = ref(false)
const hooksError = ref('')
const hookDialog = ref(false)
const hookMode = ref<'create' | 'edit'>('create')
const hookSubmitting = ref(false)
const hookError = ref('')
const hookTesting = ref<number | null>(null)
const hookEditId = ref<number | null>(null)
const hookForm = reactive({
  url: '',
  title: '',
  encryptionType: 0 as 0 | 1,
  password: '',
  pushEvents: true,
  tagPushEvents: true,
  issuesEvents: true,
  noteEvents: true,
  mergeRequestsEvents: true,
})

async function loadHooks() {
  if (!accountId.value) return
  hooksLoading.value = true
  hooksError.value = ''
  try {
    const result = await fetchHooks(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100 })
    hooks.value = result.items
  } catch (err) {
    hooksError.value = errText(err)
    hooks.value = []
  } finally {
    hooksLoading.value = false
  }
}

function openHookCreate() {
  hookMode.value = 'create'
  hookEditId.value = null
  hookForm.url = ''
  hookForm.title = ''
  hookForm.encryptionType = 0
  hookForm.password = ''
  hookForm.pushEvents = true
  hookForm.tagPushEvents = true
  hookForm.issuesEvents = true
  hookForm.noteEvents = true
  hookForm.mergeRequestsEvents = true
  hookError.value = ''
  hookDialog.value = true
}

function openHookEdit(hook: Webhook) {
  hookMode.value = 'edit'
  hookEditId.value = hook.id
  hookForm.url = hook.url
  hookForm.title = hook.title ?? ''
  hookForm.encryptionType = hook.encryptionType === 1 ? 1 : 0
  hookForm.password = ''
  hookForm.pushEvents = hook.pushEvents
  hookForm.tagPushEvents = hook.tagPushEvents
  hookForm.issuesEvents = hook.issuesEvents
  hookForm.noteEvents = hook.noteEvents
  hookForm.mergeRequestsEvents = hook.mergeRequestsEvents
  hookError.value = ''
  hookDialog.value = true
}

async function submitHook() {
  if (!accountId.value || hookSubmitting.value) return
  hookError.value = ''
  if (!hookForm.url.trim() || !/^https?:\/\//i.test(hookForm.url.trim())) {
    hookError.value = t('cfg.webhookUrlRequired')
    return
  }
  hookSubmitting.value = true
  try {
    const payload = {
      url: hookForm.url.trim(),
      title: hookForm.title.trim() || undefined,
      encryptionType: hookForm.encryptionType,
      password: hookForm.password || undefined,
      pushEvents: hookForm.pushEvents,
      tagPushEvents: hookForm.tagPushEvents,
      issuesEvents: hookForm.issuesEvents,
      noteEvents: hookForm.noteEvents,
      mergeRequestsEvents: hookForm.mergeRequestsEvents,
    }
    if (hookMode.value === 'create') {
      await createHook(accountId.value, props.owner, props.repoName, payload)
      ui.success(t('cfg.webhookCreateSuccess'))
    } else if (hookEditId.value !== null) {
      await updateHook(accountId.value, props.owner, props.repoName, hookEditId.value, payload)
      ui.success(t('cfg.webhookUpdateSuccess'))
    }
    await logStore.logOperation({
      module: 'repo',
      action: hookMode.value === 'create' ? 'hook.create' : 'hook.update',
      result: 'success',
      message: `${hookMode.value === 'create' ? '创建' : '更新'} Webhook ${fullName.value}：${hookForm.url.trim()}`,
      accountId: accountId.value,
    })
    hookDialog.value = false
    hookForm.password = ''
    await loadHooks()
  } catch (err) {
    hookError.value = errText(err)
  } finally {
    hookSubmitting.value = false
  }
}

async function removeHook(hook: Webhook) {
  if (!accountId.value) return
  if (!(await confirmDanger(t('cfg.webhookDeleteConfirm', { url: hook.url }), t('cfg.webhookDelete')))) return
  try {
    await deleteHook(accountId.value, props.owner, props.repoName, hook.id)
    ui.success(t('cfg.webhookDeleteSuccess'))
    await loadHooks()
  } catch (err) {
    ui.error(errText(err))
  }
}

async function runHookTest(hook: Webhook) {
  if (!accountId.value) return
  hookTesting.value = hook.id
  try {
    await testHook(accountId.value, props.owner, props.repoName, hook.id)
    ui.success(t('cfg.webhookTestSuccess'))
    await loadHooks()
  } catch (err) {
    ui.error(`${t('cfg.webhookTestFailed')}：${errText(err)}`)
  } finally {
    hookTesting.value = null
  }
}

/* ============ 基础设置 ============ */
const basicForm = reactive({
  name: '',
  description: '',
  homepage: '',
  private: false,
  defaultBranch: '',
  hasIssues: true,
  hasWiki: false,
  pullRequestsEnabled: true,
  canComment: true,
})
const basicSaving = ref(false)
const basicError = ref('')

function resetBasicForm() {
  basicForm.name = props.repoInfo.name
  basicForm.description = props.repoInfo.description ?? ''
  basicForm.homepage = props.repoInfo.homepage ?? ''
  basicForm.private = props.repoInfo.private
  basicForm.defaultBranch = props.repoInfo.defaultBranch || 'master'
  basicForm.hasIssues = props.repoInfo.hasIssues !== false
  basicForm.hasWiki = false
  basicForm.pullRequestsEnabled = props.repoInfo.pullRequestsEnabled !== false
  basicForm.canComment = true
  basicError.value = ''
}

async function saveBasic() {
  if (!accountId.value || basicSaving.value) return
  basicError.value = ''
  if (!basicForm.name.trim()) {
    basicError.value = t('cfg.repoName')
    return
  }
  const visibilityChanged = basicForm.private !== props.repoInfo.private
  const confirmed = await confirmDanger(
    visibilityChanged ? `${t('cfg.repoUpdateConfirmVisibility')}\n${t('cfg.repoUpdateConfirmDesc', { name: fullName.value })}` : t('cfg.repoUpdateConfirmDesc', { name: fullName.value }),
    t('cfg.repoUpdateConfirmTitle'),
  )
  if (!confirmed) return
  basicSaving.value = true
  try {
    await updateRepo(accountId.value, props.owner, props.repoName, {
      name: basicForm.name.trim(),
      description: basicForm.description,
      homepage: basicForm.homepage.trim() || undefined,
      private: basicForm.private,
      default_branch: basicForm.defaultBranch.trim() || undefined,
      has_issues: basicForm.hasIssues,
      has_wiki: basicForm.hasWiki,
      pull_requests_enabled: basicForm.pullRequestsEnabled,
      can_comment: basicForm.canComment,
    })
    ui.success(t('cfg.repoUpdateSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'repo.update', result: 'success', message: `更新仓库设置 ${fullName.value}`, accountId: accountId.value })
    emit('updated')
  } catch (err) {
    basicError.value = errText(err)
  } finally {
    basicSaving.value = false
  }
}

const deletingRepo = ref(false)

async function deleteCurrentRepo() {
  if (!accountId.value || deletingRepo.value) return
  try {
    await ElMessageBox.prompt(
      t('cfg.deleteRepoPrompt', { name: fullName.value, repo: props.repoName }),
      t('cfg.deleteRepoConfirmTitle'),
      {
        type: 'warning',
        confirmButtonText: t('cfg.deleteRepo'),
        cancelButtonText: t('common.cancel'),
        confirmButtonClass: 'el-button--danger',
        inputPlaceholder: props.repoName,
        inputValidator: (value: string) => (value?.trim() === props.repoName ? true : t('cfg.deleteRepoPromptInvalid', { repo: props.repoName })),
      },
    )
  } catch {
    return
  }
  deletingRepo.value = true
  basicError.value = ''
  try {
    await deleteRepo(accountId.value, props.owner, props.repoName)
    const cacheResources = ['repos', 'repo-count', 'repo', 'contents', 'commits', 'branches', 'issues', 'pulls', 'releases']
    await Promise.all(
      cacheResources.map((resource) =>
        resource === 'repos' || resource === 'repo-count'
          ? invalidateCache(accountId.value as string, { resource })
          : invalidateCache(accountId.value as string, { resource, repoFullName: fullName.value }),
      ),
    ).catch(() => undefined)
    await logStore.logOperation({ module: 'repo', action: 'repo.delete', result: 'success', message: `删除仓库 ${fullName.value}`, accountId: accountId.value })
    ui.success(t('cfg.deleteRepoSuccess'))
    emit('deleted')
  } catch (err) {
    basicError.value = errText(err)
  } finally {
    deletingRepo.value = false
  }
}

watch(section, (value) => {
  if (value === 'members') void loadMembers()
  else if (value === 'protection') void loadBranches()
  else if (value === 'webhooks') void loadHooks()
  else resetBasicForm()
})

watch(
  () => props.repoInfo.fullName,
  () => resetBasicForm(),
)

onMounted(() => {
  resetBasicForm()
  void loadMembers()
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; min-width: 0">
    <div v-if="!canAdmin" class="gm-card">
      <el-alert type="warning" :closable="false" show-icon :title="t('cfg.noPermissionTitle')" :description="t('cfg.noPermissionDesc')" />
    </div>

    <template v-else>
      <div class="gm-card gm-card-flush">
        <div class="gm-tabs" style="padding: 0 8px">
          <button class="gm-tab" :class="{ active: section === 'members' }" @click="section = 'members'"><el-icon><User /></el-icon><span>{{ t('cfg.collaborators') }}</span></button>
          <button class="gm-tab" :class="{ active: section === 'protection' }" @click="section = 'protection'"><el-icon><Lock /></el-icon><span>{{ t('cfg.branchProtection') }}</span></button>
          <button class="gm-tab" :class="{ active: section === 'webhooks' }" @click="section = 'webhooks'"><el-icon><Connection /></el-icon><span>{{ t('cfg.webhooks') }}</span></button>
          <button class="gm-tab" :class="{ active: section === 'basic' }" @click="section = 'basic'"><el-icon><Setting /></el-icon><span>{{ t('cfg.repoBasic') }}</span></button>
        </div>
      </div>

      <!-- 协作者 -->
      <div v-if="section === 'members'" class="gm-card">
        <div class="gm-card-title">
          <span>{{ t('cfg.collaboratorsTitle') }}</span>
          <div class="gm-flex">
            <el-button size="small" :loading="membersLoading" @click="loadMembers"><el-icon><Refresh /></el-icon></el-button>
            <el-button size="small" type="primary" @click="openAddMember"><el-icon><Plus /></el-icon><span>{{ t('cfg.addCollaborator') }}</span></el-button>
          </div>
        </div>
        <p class="gm-small gm-muted" style="margin-top: 0">{{ t('cfg.collaboratorsDesc') }}</p>
        <StateBlock :loading="membersLoading && !members.length" :error="membersError" :empty="!membersLoading && !membersError && !members.length" :empty-text="t('cfg.noCollaborators')" @retry="loadMembers">
          <div class="gm-table-wrap">
            <table class="gm-table gm-table-mobile-card">
              <thead>
                <tr>
                  <th>{{ t('cfg.member') }}</th>
                  <th style="width: 190px">{{ t('cfg.permissionLabel') }}</th>
                  <th style="width: 150px">{{ t('cfg.joinedAt') }}</th>
                  <th style="width: 170px">{{ t('common.actions') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="member in members" :key="member.login">
                  <td data-label="Member">
                    <div class="gm-flex">
                      <img v-if="member.avatarUrl" :src="member.avatarUrl" class="gm-avatar" :alt="member.login" referrerpolicy="no-referrer" />
                      <div>
                        <div style="font-weight: 600">{{ member.name || member.login }}</div>
                        <div class="gm-small gm-muted">{{ member.login }}</div>
                      </div>
                    </div>
                  </td>
                  <td data-label="Permission">
                    <el-select v-if="member.permission" :model-value="member.permission" size="small" :loading="permBusy === member.login" @update:model-value="(v: any) => updateMemberPermission(member, v)">
                      <el-option :label="t('cfg.permissionPull')" value="pull" />
                      <el-option :label="t('cfg.permissionPush')" value="push" />
                      <el-option :label="t('cfg.permissionAdmin')" value="admin" />
                    </el-select>
                    <span v-else class="gm-chip">{{ t('cfg.permissionPush') }}</span>
                  </td>
                  <td data-label="Joined"><span class="gm-small gm-muted">{{ member.joinedAt ? formatDateTime(member.joinedAt, settingsStore.locale) : t('common.noData') }}</span></td>
                  <td data-label="Actions">
                    <el-button size="small" @click="openEditMember(member)">{{ t('common.edit') }}</el-button>
                    <el-button size="small" type="danger" plain @click="removeMember(member)"><el-icon><Delete /></el-icon><span>{{ t('common.remove') }}</span></el-button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </StateBlock>
      </div>

      <!-- 分支保护 -->
      <template v-else-if="section === 'protection'">
        <div class="gm-card">
          <div class="gm-card-title">
            <span>{{ t('cfg.branchProtection') }}</span>
            <div class="gm-flex-wrap gm-flex">
              <el-button size="small" :loading="branchesLoading" @click="loadBranches"><el-icon><Refresh /></el-icon></el-button>
              <el-button size="small" @click="openRuleDialog('create')"><el-icon><Plus /></el-icon><span>{{ t('cfg.createRule') }}</span></el-button>
              <el-button size="small" @click="openRuleDialog('edit')">{{ t('cfg.updateRuleTitle') }}</el-button>
              <el-button size="small" type="danger" plain @click="openRuleDialog('delete')">{{ t('cfg.ruleDelete') }}</el-button>
            </div>
          </div>
          <p class="gm-small gm-muted" style="margin-top: 0">{{ t('cfg.branchProtectionNote') }}</p>
          <div class="gm-small gm-tertiary gm-mb-8">{{ t('cfg.branchProtectionReadNote') }}</div>
          <StateBlock :loading="branchesLoading && !branches.length" :error="branchesError" :empty="!branchesLoading && !branchesError && !branches.length" :empty-text="t('branchTab.noBranches')" @retry="loadBranches">
            <div class="gm-list">
              <div v-for="branch in branches" :key="branch.name" class="gm-list-row" style="align-items: center; padding: 8px 10px">
                <div class="gm-grow" style="min-width: 0">
                  <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                    <span class="gm-mono" style="font-weight: 600">{{ branch.name }}</span>
                    <span v-if="branch.default" class="gm-chip primary">{{ t('branchTab.default') }}</span>
                    <span class="gm-chip" :class="branch.protected ? 'warning' : 'info'">{{ branch.protected ? t('cfg.branchProtectedTag') : t('cfg.branchUnprotected') }}</span>
                  </div>
                  <div class="gm-small gm-muted gm-mt-8 gm-ellipsis">{{ branch.commitMessage || t('common.noData') }}</div>
                </div>
                <el-button size="small" :loading="protectBusy === branch.name" @click="toggleProtect(branch)">
                  <el-icon><component :is="branch.protected ? Unlock : Lock" /></el-icon>
                  <span>{{ branch.protected ? t('cfg.unprotectBranch') : t('cfg.protectBranch') }}</span>
                </el-button>
              </div>
            </div>
          </StateBlock>
        </div>
      </template>

      <!-- Webhook -->
      <div v-else-if="section === 'webhooks'" class="gm-card">
        <div class="gm-card-title">
          <span>{{ t('cfg.webhooksTitle') }}</span>
          <div class="gm-flex">
            <el-button size="small" :loading="hooksLoading" @click="loadHooks"><el-icon><Refresh /></el-icon></el-button>
            <el-button size="small" type="primary" @click="openHookCreate"><el-icon><Plus /></el-icon><span>{{ t('cfg.webhookCreate') }}</span></el-button>
          </div>
        </div>
        <p class="gm-small gm-muted" style="margin-top: 0">{{ t('cfg.webhooksDesc') }} {{ t('cfg.webhookSecretOnce') }}</p>
        <StateBlock :loading="hooksLoading && !hooks.length" :error="hooksError" :empty="!hooksLoading && !hooksError && !hooks.length" :empty-text="t('cfg.noWebhooks')" @retry="loadHooks">
          <div class="gm-list">
            <div v-for="hook in hooks" :key="hook.id" class="gm-list-row" style="flex-direction: column; align-items: stretch; gap: 6px">
              <div class="gm-flex-between">
                <div class="gm-grow" style="min-width: 0">
                  <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                    <span style="font-weight: 600">{{ hook.title || hook.url }}</span>
                    <span v-if="hook.createdAt" class="gm-small gm-tertiary">{{ formatRelative(hook.createdAt, settingsStore.locale) }}</span>
                  </div>
                  <div class="gm-mono gm-small gm-break gm-mt-8">{{ hook.url }}</div>
                </div>
                <div class="gm-flex-wrap gm-flex">
                  <el-button size="small" :loading="hookTesting === hook.id" @click="runHookTest(hook)">{{ t('cfg.webhookTest') }}</el-button>
                  <el-button size="small" @click="openHookEdit(hook)"><el-icon><Edit /></el-icon></el-button>
                  <el-button size="small" type="danger" plain @click="removeHook(hook)"><el-icon><Delete /></el-icon></el-button>
                </div>
              </div>
              <div class="gm-flex-wrap gm-flex" style="gap: 4px">
                <span class="gm-chip" :class="hook.pushEvents ? 'success' : ''">{{ t('cfg.webhookPush') }}</span>
                <span class="gm-chip" :class="hook.tagPushEvents ? 'success' : ''">{{ t('cfg.webhookTagPush') }}</span>
                <span class="gm-chip" :class="hook.issuesEvents ? 'success' : ''">{{ t('cfg.webhookIssues') }}</span>
                <span class="gm-chip" :class="hook.noteEvents ? 'success' : ''">{{ t('cfg.webhookNote') }}</span>
                <span class="gm-chip" :class="hook.mergeRequestsEvents ? 'success' : ''">{{ t('cfg.webhookMergeRequests') }}</span>
              </div>
              <div class="gm-small gm-muted">
                {{ t('cfg.webhookLastResult') }}：
                <template v-if="hook.resultCode !== null && hook.resultCode !== undefined || hook.result">{{ hook.resultCode ?? '' }} {{ hook.result ?? '' }}</template>
                <template v-else>{{ t('cfg.webhookNeverTested') }}</template>
                <span v-if="hook.encryptionType === 1" class="gm-chip" style="margin-left: 6px">{{ t('cfg.webhookEncryptionPassword') }} / 签名密钥</span>
              </div>
            </div>
          </div>
        </StateBlock>
      </div>

      <!-- 基础设置 -->
      <div v-else class="gm-card">
        <div class="gm-card-title">{{ t('cfg.repoBasicTitle') }}</div>
        <p class="gm-small gm-muted" style="margin-top: 0">{{ t('cfg.repoBasicDesc') }}</p>
        <el-form label-position="top" @submit.prevent="saveBasic">
          <div class="gm-form-grid">
            <el-form-item :label="t('cfg.repoName')" required><el-input v-model="basicForm.name" maxlength="100" /></el-form-item>
            <el-form-item :label="t('cfg.repoDefaultBranch')"><el-input v-model="basicForm.defaultBranch" /></el-form-item>
            <el-form-item :label="t('cfg.repoHomepage')"><el-input v-model="basicForm.homepage" placeholder="https://" /></el-form-item>
            <el-form-item :label="t('cfg.repoVisibility')">
              <el-radio-group v-model="basicForm.private">
                <el-radio :value="false">{{ t('cfg.repoPublic') }}</el-radio>
                <el-radio :value="true">{{ t('cfg.repoPrivate') }}</el-radio>
              </el-radio-group>
            </el-form-item>
          </div>
          <el-form-item :label="t('cfg.repoDescription')"><el-input v-model="basicForm.description" maxlength="300" /></el-form-item>
          <div class="gm-flex-wrap gm-flex" style="gap: 6px 16px">
            <el-checkbox v-model="basicForm.hasIssues">{{ t('cfg.repoHasIssues') }}</el-checkbox>
            <el-checkbox v-model="basicForm.hasWiki">{{ t('cfg.repoHasWiki') }}</el-checkbox>
            <el-checkbox v-model="basicForm.pullRequestsEnabled">{{ t('cfg.repoPullRequests') }}</el-checkbox>
            <el-checkbox v-model="basicForm.canComment">{{ t('cfg.repoCanComment') }}</el-checkbox>
          </div>
          <el-alert v-if="basicError" type="error" :title="basicError" :closable="false" show-icon class="gm-mt-8" />
          <div class="gm-flex-wrap gm-flex gm-mt-12">
            <el-button type="primary" :loading="basicSaving" native-type="submit"><el-icon><Setting /></el-icon><span>{{ t('cfg.saveRepo') }}</span></el-button>
            <el-button @click="resetBasicForm">{{ t('common.reset') }}</el-button>
            <span class="gm-small gm-tertiary">{{ t('cfg.settingsHint') }}</span>
          </div>
        </el-form>
        <div class="gm-danger-zone">
          <div class="gm-grow" style="min-width: 0">
            <div class="gm-danger-title">{{ t('cfg.deleteRepo') }}</div>
            <div class="gm-small gm-muted">{{ t('cfg.deleteRepoDesc', { name: fullName }) }}</div>
          </div>
          <el-button type="danger" :loading="deletingRepo" @click="deleteCurrentRepo">
            <el-icon><Delete /></el-icon><span>{{ t('cfg.deleteRepo') }}</span>
          </el-button>
        </div>
      </div>
    </template>

    <!-- 协作者弹窗 -->
    <el-dialog v-model="memberDialog" :title="memberMode === 'add' ? t('cfg.addCollaboratorTitle') : t('cfg.updatePermissionTitle')" width="440px">
      <el-form label-position="top" @submit.prevent="submitMember">
        <el-form-item :label="t('cfg.username')" required>
          <el-input v-model="memberForm.username" :disabled="memberMode === 'edit'" :placeholder="t('cfg.usernamePlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('cfg.permissionLabel')" required>
          <el-radio-group v-model="memberForm.permission">
            <el-radio value="pull">{{ t('cfg.permissionPull') }}</el-radio>
            <el-radio value="push">{{ t('cfg.permissionPush') }}</el-radio>
            <el-radio value="admin">{{ t('cfg.permissionAdmin') }}</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-alert v-if="memberError" type="error" :title="memberError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="memberDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="memberSubmitting" native-type="submit">{{ memberMode === 'add' ? t('cfg.addMember') : t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 保护规则弹窗 -->
    <el-dialog v-model="ruleDialog" :title="ruleMode === 'create' ? t('cfg.createRuleTitle') : ruleMode === 'edit' ? t('cfg.updateRuleTitle') : t('cfg.ruleDelete')" width="560px">
      <el-form label-position="top" @submit.prevent="submitRule">
        <el-form-item :label="t('cfg.wildcard')" required>
          <el-input v-model="ruleForm.wildcard" :placeholder="t('cfg.ruleWildcardPlaceholder')" />
        </el-form-item>
        <template v-if="ruleMode !== 'delete'">
          <el-form-item v-if="ruleMode === 'edit'" :label="t('cfg.wildcard')"><el-input v-model="ruleForm.newWildcard" :placeholder="t('cfg.ruleWildcardPlaceholder')" /></el-form-item>
          <div class="gm-form-grid">
            <el-form-item :label="t('cfg.pusher')" required><el-input v-model="ruleForm.pusher" :placeholder="t('cfg.ruleRolePlaceholder')" /></el-form-item>
            <el-form-item :label="t('cfg.merger')" required><el-input v-model="ruleForm.merger" :placeholder="t('cfg.ruleRolePlaceholder')" /></el-form-item>
            <el-form-item :label="t('cfg.mode')">
              <el-select v-model="ruleForm.mode" style="width: 100%">
                <el-option :label="t('cfg.modeStandard')" value="standard" />
                <el-option :label="t('cfg.modeReview')" value="review" />
              </el-select>
            </el-form-item>
            <el-form-item :label="t('cfg.escapeList')"><el-input v-model="ruleForm.escapeList" :placeholder="t('cfg.escapeListPlaceholder')" /></el-form-item>
          </div>
          <div class="gm-small gm-tertiary gm-mb-8">{{ t('cfg.ruleRoleDeveloper') }} · {{ t('cfg.ruleRoleAdmin') }} · {{ t('cfg.ruleRoleNone') }} · {{ t('cfg.ruleRoleCustom') }}</div>
        </template>
        <div v-else class="gm-small gm-muted gm-mb-8">{{ t('cfg.ruleDeleteConfirm', { wildcard: ruleForm.wildcard || '…' }) }}</div>
        <el-alert v-if="ruleError" type="error" :title="ruleError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="ruleDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button :type="ruleMode === 'delete' ? 'danger' : 'primary'" :loading="ruleSubmitting" native-type="submit">{{ ruleMode === 'delete' ? t('cfg.ruleDelete') : t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- Webhook 弹窗 -->
    <el-dialog v-model="hookDialog" :title="hookMode === 'create' ? t('cfg.webhookCreateTitle') : t('cfg.webhookEditTitle')" width="600px" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="submitHook">
        <el-form-item :label="t('cfg.webhookUrl')" required><el-input v-model="hookForm.url" :placeholder="t('cfg.webhookUrlPlaceholder')" /></el-form-item>
        <div class="gm-form-grid">
          <el-form-item :label="t('cfg.webhookTitle')"><el-input v-model="hookForm.title" :placeholder="t('cfg.webhookTitlePlaceholder')" maxlength="80" /></el-form-item>
          <el-form-item :label="t('cfg.webhookEncryption')">
            <el-select v-model="hookForm.encryptionType" style="width: 100%">
              <el-option :label="`${t('cfg.webhookEncryptionPassword')}（0）`" :value="0" />
              <el-option :label="`签名密钥（1）`" :value="1" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item :label="t('cfg.webhookSecret')">
          <el-input v-model="hookForm.password" type="password" show-password :placeholder="hookMode === 'edit' ? t('cfg.webhookSecretPlaceholder') : t('cfg.webhookSecretPlaceholder')" autocomplete="off" />
          <div class="gm-small gm-tertiary">{{ t('cfg.webhookSecretHint') }} {{ t('cfg.webhookSecretOnce') }}</div>
        </el-form-item>
        <el-form-item :label="t('cfg.webhookEvents')">
          <div class="gm-flex-wrap gm-flex" style="gap: 4px 14px">
            <el-checkbox v-model="hookForm.pushEvents">{{ t('cfg.webhookPush') }}</el-checkbox>
            <el-checkbox v-model="hookForm.tagPushEvents">{{ t('cfg.webhookTagPush') }}</el-checkbox>
            <el-checkbox v-model="hookForm.issuesEvents">{{ t('cfg.webhookIssues') }}</el-checkbox>
            <el-checkbox v-model="hookForm.noteEvents">{{ t('cfg.webhookNote') }}</el-checkbox>
            <el-checkbox v-model="hookForm.mergeRequestsEvents">{{ t('cfg.webhookMergeRequests') }}</el-checkbox>
          </div>
          <div class="gm-small gm-tertiary">{{ t('cfg.webhookEnabledHint') }}</div>
        </el-form-item>
        <el-alert v-if="hookError" type="error" :title="hookError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="hookDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="hookSubmitting" native-type="submit">{{ hookMode === 'create' ? t('cfg.webhookCreate') : t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
.gm-danger-zone {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--gm-danger) 35%, var(--gm-border));
  border-radius: var(--gm-radius);
  background: color-mix(in srgb, var(--gm-danger) 6%, var(--gm-surface));
}
.gm-danger-title {
  font-weight: 600;
  color: var(--gm-danger);
}
@media (max-width: 640px) {
  .gm-danger-zone :deep(.el-button) {
    width: 100%;
  }
}
</style>
