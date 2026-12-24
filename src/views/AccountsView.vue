<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Plus, Upload, Download, Refresh, Delete, Edit, CircleCheck, Warning } from '@element-plus/icons-vue'
import type { Account, AccountStatus, RepoSortField } from '@/shared/types'
import { formatDateTime } from '@/shared/format'
import { isGiteeApiError, toGiteeApiError } from '@/shared/errors'
import { buildOAuthAuthorizeUrl, exchangeOAuthCode } from '@/api/client'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLogStore } from '@/stores/log'
import { useUiStore } from '@/stores/ui'
import { exportEncryptedBackup, exportRedactedConfig, importBackup } from '@/domain/backup'
import { saveTextFile } from '@/platform/files'
import StateBlock from '@/components/common/StateBlock.vue'
import CopyText from '@/components/common/CopyText.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const logStore = useLogStore()
const ui = useUiStore()

const KNOWN_SCOPES = ['user_info', 'projects', 'pull_requests', 'issues', 'notes', 'keys', 'hook', 'groups', 'gists', 'enterprises']
const OAUTH_SCOPES = ['user_info', 'projects', 'pull_requests', 'issues', 'notes', 'keys', 'hook', 'groups']
const OAUTH_SESSION_KEY = 'gitee-mate:oauth-session'

const groupFilter = ref('__all__')
const groupOptions = computed(() => {
  const groups = accountStore.accountGroups
  return groups
})
const filteredAccounts = computed(() => {
  const list = [...accountStore.sortedAccounts]
  if (groupFilter.value === '__all__') return list
  if (groupFilter.value === '__none__') return list.filter((a) => !a.group)
  return list.filter((a) => a.group === groupFilter.value)
})

const statusType: Record<AccountStatus, 'success' | 'danger' | 'warning' | 'info'> = {
  active: 'success',
  invalid: 'danger',
  scope_insufficient: 'warning',
  rate_limited: 'warning',
  network_error: 'info',
  unknown: 'info',
}

function accountDisplay(account: Account): string {
  return account.note ? `${account.note}（${account.login}）` : account.login
}

function visibleScopes(account: Account): string[] {
  if (!account.scopes?.length) return []
  return account.scopes.filter((s) => KNOWN_SCOPES.includes(s))
}

function maskEmail(email?: string): string {
  if (!email) return '—'
  if (settingsStore.settings.privacyMode) return '***'
  const at = email.indexOf('@')
  if (at <= 0) return '***'
  return `${email[0]}***${email.slice(at)}`
}

/* ------------------------------ 添加账号 ------------------------------ */
const addDialog = ref(false)
const addTab = ref<'token' | 'oauth'>('token')
const addSubmitting = ref(false)
const addError = ref('')
const tokenForm = reactive({
  token: '',
  note: '',
  group: '',
  cacheTtl: '',
  defaultRepoSort: '' as '' | RepoSortField,
})
const oauthForm = reactive({
  clientId: '',
  clientSecret: '',
  rememberSecret: false,
  scopes: [...OAUTH_SCOPES],
  code: '',
  error: '',
  pending: false,
})
const redirectUri = computed(() => {
  try {
    return `${window.location.origin}${window.location.pathname}`
  } catch {
    return ''
  }
})
const oauthAvailable = computed(() => typeof window !== 'undefined' && window.location.origin !== 'null' && window.location.protocol !== 'file:')

function openAddDialog(tab: 'token' | 'oauth' = 'token') {
  addTab.value = tab
  addError.value = ''
  addDialog.value = true
}

function resetAddForms() {
  tokenForm.token = ''
  tokenForm.note = ''
  tokenForm.group = ''
  tokenForm.cacheTtl = ''
  tokenForm.defaultRepoSort = ''
  oauthForm.clientId = ''
  oauthForm.clientSecret = ''
  oauthForm.rememberSecret = false
  oauthForm.scopes = [...OAUTH_SCOPES]
  oauthForm.code = ''
  oauthForm.error = ''
  oauthForm.pending = false
  addError.value = ''
}

function addOptions() {
  return {
    note: tokenForm.note.trim() || undefined,
    group: tokenForm.group.trim() || undefined,
    cacheTtlMinutes: String(tokenForm.cacheTtl).trim() === '' ? undefined : Math.max(0, Number(tokenForm.cacheTtl) || 0),
    defaultRepoSort: tokenForm.defaultRepoSort || undefined,
  }
}

async function submitToken() {
  if (addSubmitting.value) return
  addError.value = ''
  const token = tokenForm.token.trim()
  if (!token) {
    addError.value = t('account.tokenPlaceholder')
    return
  }
  addSubmitting.value = true
  try {
    const result = await accountStore.addAccountByToken(token, addOptions())
    if (result.duplicate) {
      try {
        await ElMessageBox.confirm(t('account.duplicateDesc', { login: result.existing.login }), t('account.duplicateTitle'), {
          type: 'warning',
          confirmButtonText: t('account.updateToken'),
          cancelButtonText: t('common.cancel'),
        })
      } catch {
        return
      }
      await accountStore.updateAccountToken(result.existing.id, token)
      const patch = addOptions()
      if (patch.note || patch.group) await accountStore.updateAccount(result.existing.id, { note: patch.note, group: patch.group })
      ui.success(t('account.tokenUpdated'))
      addDialog.value = false
      resetAddForms()
      return
    }
    await accountStore.switchAccount(result.account.id)
    ui.success(t('account.addSuccess'))
    addDialog.value = false
    resetAddForms()
  } catch (error) {
    const apiError = toGiteeApiError(error)
    addError.value = `${t(`error.${apiError.code}`)}${apiError.message && !t(`error.${apiError.code}`).includes(apiError.message) ? `（${apiError.message}）` : ''}`
  } finally {
    addSubmitting.value = false
  }
}

async function startOAuth() {
  oauthForm.error = ''
  if (!oauthForm.clientId.trim()) {
    oauthForm.error = t('account.oauthClientIdRequired')
    return
  }
  if (!oauthForm.clientSecret.trim()) {
    oauthForm.error = t('account.oauthSecretRequired')
    return
  }
  if (!oauthAvailable.value) {
    oauthForm.error = t('help.faqOAuthBody')
    return
  }
  const state = `gm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  try {
    sessionStorage.setItem(
      OAUTH_SESSION_KEY,
      JSON.stringify({
        clientId: oauthForm.clientId.trim(),
        clientSecret: oauthForm.clientSecret.trim(),
        rememberSecret: oauthForm.rememberSecret,
        redirectUri: redirectUri.value,
        state,
        note: tokenForm.note.trim() || undefined,
        group: tokenForm.group.trim() || undefined,
        scopes: oauthForm.scopes,
      }),
    )
  } catch {
    oauthForm.error = t('error.UNKNOWN')
    return
  }
  if (oauthForm.rememberSecret) {
    try {
      // 记住 Client Secret 时使用本地安全存储（不打开任何明文文件）
      const { getSecureStore, OAUTH_CLIENT_SECRET_KEY } = await import('@/storage/secureStore')
      await getSecureStore().set(OAUTH_CLIENT_SECRET_KEY, JSON.stringify({ clientId: oauthForm.clientId.trim(), clientSecret: oauthForm.clientSecret.trim() }))
    } catch {
      // ignore persistence failure; sessionStorage still holds it for this flow
    }
  }
  const url = buildOAuthAuthorizeUrl({
    clientId: oauthForm.clientId.trim(),
    redirectUri: redirectUri.value,
    scope: oauthForm.scopes.join(' '),
    state,
  })
  window.location.assign(url)
}

async function exchangeManualCode() {
  oauthForm.error = ''
  if (!oauthForm.code.trim()) {
    oauthForm.error = t('account.oauthCodeMissing')
    return
  }
  if (!oauthForm.clientId.trim() || !oauthForm.clientSecret.trim()) {
    oauthForm.error = t('account.oauthSecretRequired')
    return
  }
  addSubmitting.value = true
  try {
    const tokenResult = await exchangeOAuthCode({
      clientId: oauthForm.clientId.trim(),
      clientSecret: oauthForm.clientSecret.trim(),
      code: oauthForm.code.trim(),
      redirectUri: redirectUri.value,
    })
    tokenForm.token = tokenResult.access_token
    const result = await accountStore.addAccountByToken(tokenResult.access_token, {
      note: tokenForm.note.trim() || undefined,
      group: tokenForm.group.trim() || undefined,
    })
    if (result.duplicate) {
      await ElMessageBox.confirm(t('account.duplicateDesc', { login: result.existing.login }), t('account.duplicateTitle'), {
        type: 'warning',
        confirmButtonText: t('account.updateToken'),
        cancelButtonText: t('common.cancel'),
      })
      await accountStore.updateAccountToken(result.existing.id, tokenResult.access_token)
      ui.success(t('account.tokenUpdated'))
    } else {
      await accountStore.switchAccount(result.account.id)
      ui.success(t('account.addSuccess'))
    }
    addDialog.value = false
    resetAddForms()
  } catch (error) {
    const apiError = toGiteeApiError(error)
    oauthForm.error = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    addSubmitting.value = false
  }
}

/* ------------------------------ 校验 / 切换 ------------------------------ */
async function validate(account: Account) {
  const ok = await accountStore.validateAccount(account.id)
  if (ok) ui.success(`${accountStore.accounts.find((a) => a.id === account.id)?.login ?? ''}：${t('account.validationSuccess')}`)
  else ui.error(`${account.login}：${t('account.validationFailed')}${accountStore.lastValidationError ? `（${accountStore.lastValidationError}）` : ''}`)
}

const validatingAll = ref(false)
async function validateAll() {
  validatingAll.value = true
  try {
    const result = await accountStore.validateAll()
    ui.info(`${t('account.validationSuccess')} ${result.ok}，${t('account.validationFailed')} ${result.failed}`)
  } finally {
    validatingAll.value = false
  }
}

async function setCurrent(account: Account) {
  await accountStore.switchAccount(account.id)
  ui.success(`${t('account.current')}：${accountDisplay(account)}`)
}

/* ------------------------------ 编辑 ------------------------------ */
const editDialog = ref(false)
const editSubmitting = ref(false)
const editError = ref('')
const editTarget = ref<Account | null>(null)
const editForm = reactive({
  note: '',
  group: '',
  cacheTtl: '' as string | number,
  defaultRepoSort: '' as '' | RepoSortField,
  newToken: '',
})

function openEdit(account: Account) {
  editTarget.value = account
  editForm.note = account.note ?? ''
  editForm.group = account.group ?? ''
  editForm.cacheTtl = account.cacheTtlMinutes ?? ''
  editForm.defaultRepoSort = account.defaultRepoSort ?? ''
  editForm.newToken = ''
  editError.value = ''
  editDialog.value = true
}

async function submitEdit() {
  if (!editTarget.value || editSubmitting.value) return
  editSubmitting.value = true
  editError.value = ''
  try {
    if (editForm.newToken.trim()) {
      await accountStore.updateAccountToken(editTarget.value.id, editForm.newToken.trim())
    }
    await accountStore.updateAccount(editTarget.value.id, {
      note: editForm.note,
      group: editForm.group,
      cacheTtlMinutes: String(editForm.cacheTtl).trim() === '' ? null : Number(editForm.cacheTtl),
      defaultRepoSort: editForm.defaultRepoSort || undefined,
    })
    ui.success(t('common.saved'))
    editDialog.value = false
  } catch (error) {
    const apiError = toGiteeApiError(error)
    editError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    editSubmitting.value = false
  }
}

/* ------------------------------ 删除 ------------------------------ */
const deleteDialog = ref(false)
const deleteSubmitting = ref(false)
const deleteTarget = ref<Account | null>(null)
const keepLocalRepos = ref(false)

function openDelete(account: Account) {
  deleteTarget.value = account
  keepLocalRepos.value = settingsStore.settings.keepLocalRepoOnDelete
  deleteDialog.value = true
}

async function confirmDelete() {
  if (!deleteTarget.value || deleteSubmitting.value) return
  deleteSubmitting.value = true
  try {
    await accountStore.removeAccount(deleteTarget.value.id, keepLocalRepos.value)
    ui.success(t('account.deleteSuccess'))
    deleteDialog.value = false
  } finally {
    deleteSubmitting.value = false
  }
}

/* ------------------------------ 导入 / 导出 ------------------------------ */
const exportDialog = ref(false)
const exportForm = reactive({
  password: '',
  confirm: '',
  includeCredentials: false,
  submitting: false,
  error: '',
})

async function exportConfig() {
  try {
    const text = await exportRedactedConfig(settingsStore.settings)
    const name = `giteemate-config-${new Date().toISOString().slice(0, 10)}.json`
    const saved = await saveTextFile(name, text)
    if (saved) {
      ui.success(t('account.exportConfigSuccess'))
      await logStore.logOperation({ module: 'data', action: 'backup.exportConfig', result: 'success', message: `导出脱敏配置：${name}` })
    }
  } catch (error) {
    ui.error(t('account.exportFailed', { reason: toGiteeApiError(error).message }))
  }
}

async function exportEncrypted() {
  exportForm.error = ''
  if (exportForm.password.length < 8) {
    exportForm.error = t('ui.backupPasswordWeak')
    return
  }
  if (exportForm.password !== exportForm.confirm) {
    exportForm.error = t('ui.lockSecretMismatch')
    return
  }
  exportForm.submitting = true
  try {
    const envelope = await exportEncryptedBackup(settingsStore.settings, exportForm.password, exportForm.includeCredentials)
    const name = `giteemate-backup-${new Date().toISOString().slice(0, 10)}.json`
    const saved = await saveTextFile(name, JSON.stringify(envelope, null, 2))
    if (saved) {
      ui.success(t('ui.backupExportSuccess'))
      await logStore.logOperation({
        module: 'data',
        action: 'backup.export',
        result: 'success',
        message: `导出加密备份：${name}（包含凭据：${exportForm.includeCredentials ? '是' : '否'}）`,
      })
      exportDialog.value = false
      exportForm.password = ''
      exportForm.confirm = ''
      exportForm.includeCredentials = false
    }
  } catch (error) {
    exportForm.error = toGiteeApiError(error).message
  } finally {
    exportForm.submitting = false
  }
}

const importDialog = ref(false)
const importForm = reactive({
  fileName: '',
  text: '',
  password: '',
  mode: 'merge' as 'merge' | 'replace',
  submitting: false,
  error: '',
})
const importFileInput = ref<HTMLInputElement | null>(null)

function openImport() {
  importForm.fileName = ''
  importForm.text = ''
  importForm.password = ''
  importForm.mode = 'merge'
  importForm.error = ''
  importDialog.value = true
}

function onImportFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (file.size > 20 * 1024 * 1024) {
    importForm.error = t('ui.backupFileTooLarge', { size: '20 MB' })
    return
  }
  importForm.fileName = file.name
  const reader = new FileReader()
  reader.onload = () => {
    importForm.text = String(reader.result ?? '')
    importForm.error = ''
  }
  reader.onerror = () => {
    importForm.error = t('account.importFailed', { reason: t('ui.backupInvalidFile') })
  }
  reader.readAsText(file)
}

async function submitImport() {
  importForm.error = ''
  if (!importForm.text) {
    importForm.error = t('ui.backupNoFile')
    return
  }
  importForm.submitting = true
  try {
    const summary = await importBackup(importForm.text, importForm.password, importForm.mode)
    if (summary.restoredSettings) {
      const { lock: _lock, sshKnownHosts: _hosts, sshPassphraseSaved: _pass, ...safe } = summary.restoredSettings
      settingsStore.update(safe)
      logStore.setRetention(settingsStore.settings.logRetentionMax)
    }
    await accountStore.reloadAccounts()
    ui.success(t('account.importSuccess', { added: summary.added, updated: summary.updated }))
    if (summary.kind === 'config' && summary.added + summary.updated > 0) ui.info(t('account.importNoTokenWarning'))
    await logStore.logOperation({
      module: 'data',
      action: 'backup.import',
      result: 'success',
      message: `导入备份（${importForm.mode === 'replace' ? '覆盖' : '合并'}）：新增 ${summary.added}，更新 ${summary.updated}，含令牌 ${summary.tokenCount}`,
    })
    importDialog.value = false
  } catch (error) {
    const apiError = toGiteeApiError(error)
    if (apiError.code === 'DECRYPT_FAILED') importForm.error = t('ui.backupWrongPassword')
    else if (apiError.code === 'VALIDATION_ERROR') importForm.error = t('ui.backupInvalidFile')
    else importForm.error = t('account.importFailed', { reason: apiError.message })
  } finally {
    importForm.submitting = false
  }
}

async function clearCredentials() {
  try {
    await ElMessageBox.confirm(t('ssh.clearCredentialsConfirm'), t('ui.credentialCleanup'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  try {
    const { getSecureStore, SSH_PASSPHRASE_KEY, SSH_KEY_CONTENT_KEY, OAUTH_CLIENT_SECRET_KEY } = await import('@/storage/secureStore')
    await accountStore.clearAllTokens()
    const store = getSecureStore()
    await store.delete(SSH_PASSPHRASE_KEY).catch(() => undefined)
    await store.delete(SSH_KEY_CONTENT_KEY).catch(() => undefined)
    await store.delete(OAUTH_CLIENT_SECRET_KEY).catch(() => undefined)
    ui.success(t('ssh.clearCredentialsSuccess'))
  } catch (error) {
    ui.error(toGiteeApiError(error).message)
  }
}

function closeAddDialog() {
  addDialog.value = false
  resetAddForms()
}

function openAddFromQuery() {
  if (route.query.add === '1' || route.query.onboarding === '1') {
    openAddDialog('token')
    void router.replace({ path: '/accounts' })
  }
}

// 已停留在账号页时再次点击“添加账号”（/accounts?add=1）不会重新挂载，需要监听查询参数
watch(
  () => [route.query.add, route.query.onboarding],
  () => {
    if (route.path === '/accounts') openAddFromQuery()
  },
)

onMounted(openAddFromQuery)
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('account.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('account.subtitle') }} · {{ t('account.rawTokenNeverShown') }}</p>
      </div>
      <div class="gm-page-actions">
        <el-button type="primary" @click="openAddDialog('token')">
          <el-icon><Plus /></el-icon><span>{{ t('account.addAccount') }}</span>
        </el-button>
        <el-button :loading="validatingAll" :disabled="!accountStore.accounts.length" @click="validateAll">
          <el-icon><Refresh /></el-icon><span>{{ t('account.validateAll') }}</span>
        </el-button>
        <el-button @click="openImport"><el-icon><Upload /></el-icon><span>{{ t('account.importBtn') }}</span></el-button>
        <el-dropdown trigger="click">
          <el-button>
            <el-icon><Download /></el-icon><span>{{ t('account.exportBtn') }}</span>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="exportConfig">{{ t('account.exportConfig') }}</el-dropdown-item>
              <el-dropdown-item @click="exportDialog = true">{{ t('account.exportEncrypted') }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <div v-if="!accountStore.accounts.length" class="gm-card">
      <div class="gm-empty">
        <el-icon class="gm-empty-icon"><User /></el-icon>
        <h3 style="margin: 0 0 6px; color: var(--gm-text)">{{ t('account.noAccounts') }}</h3>
        <p style="max-width: 520px; margin: 0 auto 12px">{{ t('account.noAccountsDesc') }}</p>
        <el-button type="primary" @click="openAddDialog('token')">{{ t('account.addAccount') }}</el-button>
        <div class="gm-mt-16" style="text-align: left; max-width: 560px; margin-left: auto; margin-right: auto">
          <div class="gm-card-title">{{ t('account.scopesTitle') }}</div>
          <ul class="gm-small gm-muted" style="margin: 0; padding-left: 18px; line-height: 1.8">
            <li v-for="scope in KNOWN_SCOPES.slice(0, 7)" :key="scope">{{ t(`account.scopeNames.${scope}`) }}</li>
          </ul>
          <a :href="'https://gitee.com/profile/personal_access_tokens'" target="_blank" rel="noopener noreferrer" class="gm-small">{{ t('account.tokenLink') }}</a>
        </div>
      </div>
    </div>

    <template v-else>
      <el-alert v-if="route.query.onboarding === '1'" type="info" :closable="false" :title="t('account.noAccountsDesc')" />

      <div class="gm-card">
        <div class="gm-toolbar">
          <div class="gm-filter-item" style="min-width: 180px">
            <label>{{ t('account.groupFilter') }}</label>
            <el-select v-model="groupFilter" :placeholder="t('account.groupAll')">
              <el-option :label="t('account.groupAll')" value="__all__" />
              <el-option :label="t('account.groupUngrouped')" value="__none__" />
              <el-option v-for="g in groupOptions" :key="g" :label="g" :value="g" />
            </el-select>
          </div>
          <span class="gm-small gm-muted">{{ t('account.accountCount', { count: filteredAccounts.length }) }}</span>
          <span class="gm-toolbar-spacer" />
          <el-button text size="small" type="danger" @click="clearCredentials">{{ t('ssh.clearCredentials') }}</el-button>
        </div>
      </div>

      <StateBlock :empty="!filteredAccounts.length" :empty-text="t('account.noAccounts')">
        <div class="gm-list">
          <div v-for="account in filteredAccounts" :key="account.id" class="gm-card" :style="account.id === accountStore.currentAccountId ? 'border-color: var(--gm-primary)' : ''">
            <div class="gm-flex" style="align-items: flex-start; gap: 12px; flex-wrap: wrap">
              <img v-if="account.avatarUrl" :src="account.avatarUrl" class="gm-avatar lg" :alt="account.login" referrerpolicy="no-referrer" />
              <div v-else class="gm-avatar lg" style="display: flex; align-items: center; justify-content: center"><el-icon><User /></el-icon></div>
              <div class="gm-grow">
                <div class="gm-flex-wrap gm-flex" style="gap: 6px 10px">
                  <span style="font-size: 16px; font-weight: 650">{{ accountDisplay(account) }}</span>
                  <span v-if="account.id === accountStore.currentAccountId" class="gm-chip primary">{{ t('account.current') }}</span>
                  <span class="gm-chip" :class="statusType[account.status]">
                    <el-icon><component :is="account.status === 'active' ? CircleCheck : Warning" /></el-icon>
                    {{ t(`account.statusLabel.${account.status}`) }}
                  </span>
                  <span v-if="account.group" class="gm-chip">{{ account.group }}</span>
                  <span class="gm-chip" :class="account.hasToken ? 'success' : 'warning'">{{ account.hasToken ? t('account.hasToken') : t('account.missingToken') }}</span>
                </div>
                <div class="gm-detail-meta gm-mt-8">
                  <span><el-icon><User /></el-icon>{{ account.login }}</span>
                  <span v-if="account.name">{{ account.name }}</span>
                  <span v-if="account.email" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ maskEmail(account.email) }}</span>
                  <span>{{ account.lastVerifiedAt ? t('account.lastVerified', { time: formatDateTime(account.lastVerifiedAt, settingsStore.locale) }) : t('account.neverVerified') }}</span>
                  <span v-if="account.rateLimitRemaining !== undefined">{{ t('account.rateLimitRemaining', { remaining: account.rateLimitRemaining }) }}</span>
                </div>
                <div class="gm-mt-8">
                  <div class="gm-small gm-tertiary">{{ t('account.scopesLabel') }}</div>
                  <div v-if="visibleScopes(account).length" class="gm-flex-wrap gm-flex" style="gap: 4px; margin-top: 4px">
                    <span v-for="scope in visibleScopes(account)" :key="scope" class="gm-chip">{{ scope }}</span>
                    <span v-if="account.scopes.length > visibleScopes(account).length" class="gm-chip">+{{ account.scopes.length - visibleScopes(account).length }}</span>
                  </div>
                  <div v-else class="gm-small gm-muted" style="margin-top: 4px">{{ t('account.scopesUnknown') }}</div>
                </div>
                <div v-if="account.status !== 'active' && account.statusMessage" class="gm-small gm-mt-8" style="color: var(--gm-danger)">{{ account.statusMessage }}</div>
                <div class="gm-small gm-tertiary gm-mt-8">
                  {{ t('account.authModeLabel') }}：{{ account.authMode === 'query' ? t('account.authModeQuery') : t('account.authModeHeader') }}
                  <span v-if="account.cacheTtlMinutes !== undefined"> · {{ t('account.cacheTtl') }}：{{ account.cacheTtlMinutes }}</span>
                  <span v-if="account.defaultRepoSort"> · {{ t('account.defaultRepoSort') }}：{{ account.defaultRepoSort }}</span>
                </div>
              </div>
            </div>
            <div class="gm-flex-wrap gm-flex gm-mt-12" style="gap: 6px">
              <el-button v-if="account.id !== accountStore.currentAccountId" size="small" type="primary" plain @click="setCurrent(account)">{{ t('account.setCurrent') }}</el-button>
              <el-button size="small" :loading="!!accountStore.validating[account.id]" @click="validate(account)">{{ t('account.validate') }}</el-button>
              <el-button size="small" @click="openEdit(account)"><el-icon><Edit /></el-icon><span>{{ t('common.edit') }}</span></el-button>
              <el-button size="small" type="danger" plain @click="openDelete(account)"><el-icon><Delete /></el-icon><span>{{ t('common.delete') }}</span></el-button>
            </div>
          </div>
        </div>
      </StateBlock>
    </template>

    <!-- 添加账号 -->
    <el-dialog v-model="addDialog" :title="t('account.addAccount')" width="620px" :close-on-click-modal="false" @closed="resetAddForms">
      <el-tabs v-model="addTab">
        <el-tab-pane :label="t('account.tokenTab')" name="token">
          <el-form label-position="top" @submit.prevent="submitToken">
            <el-form-item :label="t('account.tokenLabel')" required>
              <el-input v-model="tokenForm.token" type="password" show-password :placeholder="t('account.tokenPlaceholder')" autocomplete="off" />
              <div class="gm-small gm-muted gm-mt-8">{{ t('account.tokenHint') }} · <a :href="'https://gitee.com/profile/personal_access_tokens'" target="_blank" rel="noopener noreferrer">{{ t('account.tokenLink') }}</a></div>
            </el-form-item>
            <div class="gm-form-grid">
              <el-form-item :label="t('account.alias')"><el-input v-model="tokenForm.note" :placeholder="t('account.aliasPlaceholder')" maxlength="40" /></el-form-item>
              <el-form-item :label="t('account.group')"><el-input v-model="tokenForm.group" :placeholder="t('account.groupPlaceholder')" maxlength="40" /></el-form-item>
              <el-form-item :label="t('account.cacheTtl')"><el-input v-model="tokenForm.cacheTtl" type="number" min="0" :placeholder="t('account.cacheTtlHint')" /></el-form-item>
              <el-form-item :label="t('account.defaultRepoSort')">
                <el-select v-model="tokenForm.defaultRepoSort" clearable :placeholder="t('common.selectPlaceholder')">
                  <el-option :label="t('repo.sortUpdated')" value="updated" />
                  <el-option :label="t('repo.sortCreated')" value="created" />
                  <el-option :label="t('repo.sortPushed')" value="pushed" />
                  <el-option :label="t('repo.sortName')" value="full_name" />
                  <el-option :label="t('repo.sortStars')" value="stargazers_count" />
                  <el-option :label="t('repo.sortForks')" value="forks_count" />
                </el-select>
              </el-form-item>
            </div>
            <el-alert v-if="addError" type="error" :title="addError" :closable="false" show-icon class="gm-mb-8" />
            <div class="gm-flex" style="justify-content: flex-end">
              <el-button @click="closeAddDialog">{{ t('common.cancel') }}</el-button>
              <el-button type="primary" :loading="addSubmitting" native-type="submit">{{ t('account.validate') }}并{{ t('common.add') }}</el-button>
            </div>
          </el-form>
        </el-tab-pane>
        <el-tab-pane :label="t('account.oauthTab')" name="oauth">
          <el-alert v-if="!oauthAvailable" type="warning" :closable="false" :title="t('help.faqOAuthBody')" class="gm-mb-12" show-icon />
          <el-form label-position="top" @submit.prevent="exchangeManualCode">
            <div class="gm-form-grid">
              <el-form-item :label="t('account.oauthClientId')" required><el-input v-model="oauthForm.clientId" placeholder="Client ID" autocomplete="off" /></el-form-item>
              <el-form-item :label="t('account.oauthClientSecret')" required><el-input v-model="oauthForm.clientSecret" type="password" show-password placeholder="Client Secret" autocomplete="off" /></el-form-item>
            </div>
            <el-form-item :label="t('account.oauthRedirectUri')">
              <div class="gm-flex" style="width: 100%">
                <el-input :model-value="redirectUri" readonly />
                <CopyText :text="redirectUri" icon-only />
              </div>
            </el-form-item>
            <el-form-item :label="t('account.oauthScopes')">
              <el-checkbox-group v-model="oauthForm.scopes">
                <el-checkbox v-for="scope in OAUTH_SCOPES" :key="scope" :value="scope">{{ scope }}</el-checkbox>
              </el-checkbox-group>
            </el-form-item>
            <el-checkbox v-model="oauthForm.rememberSecret" class="gm-mb-8">{{ t('account.oauthRememberSecret') }}</el-checkbox>
            <div class="gm-small gm-muted gm-mb-8">{{ t('account.oauthClientSecretHint') }}</div>
            <div class="gm-flex" style="margin-bottom: 12px">
              <el-button type="primary" plain :disabled="!oauthAvailable" @click="startOAuth">{{ t('account.oauthAuthorize') }}</el-button>
            </div>
            <el-divider>{{ t('account.oauthManualCode') }}</el-divider>
            <el-form-item :label="t('account.oauthManualCode')">
              <el-input v-model="oauthForm.code" :placeholder="t('account.oauthManualCodePlaceholder')" />
            </el-form-item>
            <div class="gm-small gm-muted gm-mb-8">{{ t('account.oauthHint') }}</div>
            <el-alert v-if="oauthForm.error" type="error" :title="oauthForm.error" :closable="false" show-icon class="gm-mb-8" />
            <div class="gm-flex" style="justify-content: flex-end">
              <el-button @click="closeAddDialog">{{ t('common.cancel') }}</el-button>
              <el-button type="primary" :loading="addSubmitting" native-type="submit">{{ t('account.oauthExchange') }}</el-button>
            </div>
          </el-form>
        </el-tab-pane>
      </el-tabs>
    </el-dialog>

    <!-- 编辑账号 -->
    <el-dialog v-model="editDialog" :title="t('account.editTitle')" width="520px" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="submitEdit">
        <el-form-item :label="t('account.alias')"><el-input v-model="editForm.note" :placeholder="t('account.aliasPlaceholder')" maxlength="40" /></el-form-item>
        <el-form-item :label="t('account.group')">
          <el-select v-model="editForm.group" filterable allow-create clearable style="width: 100%" :placeholder="t('account.groupPlaceholder')">
            <el-option v-for="g in groupOptions" :key="g" :label="g" :value="g" />
          </el-select>
        </el-form-item>
        <div class="gm-form-grid">
          <el-form-item :label="t('account.cacheTtl')"><el-input v-model="editForm.cacheTtl" type="number" min="0" :placeholder="t('account.cacheTtlHint')" /></el-form-item>
          <el-form-item :label="t('account.defaultRepoSort')">
            <el-select v-model="editForm.defaultRepoSort" clearable :placeholder="t('common.selectPlaceholder')">
              <el-option :label="t('repo.sortUpdated')" value="updated" />
              <el-option :label="t('repo.sortCreated')" value="created" />
              <el-option :label="t('repo.sortPushed')" value="pushed" />
              <el-option :label="t('repo.sortName')" value="full_name" />
              <el-option :label="t('repo.sortStars')" value="stargazers_count" />
              <el-option :label="t('repo.sortForks')" value="forks_count" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item :label="t('account.newToken')">
          <el-input v-model="editForm.newToken" type="password" show-password :placeholder="t('account.tokenKeepHint')" autocomplete="off" />
        </el-form-item>
        <div class="gm-small gm-muted gm-mb-8">{{ t('account.authModeHint') }}</div>
        <el-alert v-if="editError" type="error" :title="editError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="editDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="editSubmitting" native-type="submit">{{ t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 删除账号 -->
    <el-dialog v-model="deleteDialog" :title="t('account.deleteTitle')" width="460px">
      <p v-if="deleteTarget" style="margin-top: 0">
        <strong>{{ accountDisplay(deleteTarget) }}</strong>
      </p>
      <el-alert type="error" :closable="false" show-icon :title="t('account.deleteConfirm')" />
      <el-checkbox v-model="keepLocalRepos" class="gm-mt-12">{{ t('account.keepLocalRepos') }}</el-checkbox>
      <template #footer>
        <el-button @click="deleteDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" :loading="deleteSubmitting" @click="confirmDelete">{{ t('common.delete') }}</el-button>
      </template>
    </el-dialog>

    <!-- 导出加密备份 -->
    <el-dialog v-model="exportDialog" :title="t('account.exportEncrypted')" width="480px" :close-on-click-modal="false">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('account.exportEncryptedHint') }}</p>
      <el-form label-position="top" @submit.prevent="exportEncrypted">
        <el-form-item :label="t('ui.backupPassword')" required>
          <el-input v-model="exportForm.password" type="password" show-password :placeholder="t('ui.backupPasswordPlaceholder')" autocomplete="new-password" />
        </el-form-item>
        <el-form-item :label="t('ui.backupPasswordConfirm')" required>
          <el-input v-model="exportForm.confirm" type="password" show-password autocomplete="new-password" />
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="exportForm.includeCredentials">{{ t('ui.backupIncludeCredentials') }}</el-checkbox>
          <div class="gm-small gm-muted">{{ t('ui.backupIncludeCredentialsHint') }}</div>
        </el-form-item>
        <el-alert v-if="exportForm.error" type="error" :title="exportForm.error" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="exportDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="exportForm.submitting" native-type="submit">{{ t('ui.backupExportBtn') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 导入 -->
    <el-dialog v-model="importDialog" :title="t('account.importTitle')" width="540px" :close-on-click-modal="false">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('account.importHint') }}</p>
      <div class="gm-flex gm-mb-12">
        <input ref="importFileInput" type="file" accept=".json,application/json" style="display: none" @change="onImportFileChange" />
        <el-button @click="importFileInput?.click()">{{ t('ui.backupImportBtn') }}</el-button>
        <span v-if="importForm.fileName" class="gm-small gm-muted gm-ellipsis">{{ importForm.fileName }}</span>
      </div>
      <el-form label-position="top">
        <el-form-item :label="t('ui.backupPassword')">
          <el-input v-model="importForm.password" type="password" show-password :placeholder="t('account.importPasswordPlaceholder')" autocomplete="off" />
        </el-form-item>
        <el-form-item :label="t('account.importModeLabel')">
          <el-radio-group v-model="importForm.mode">
            <el-radio value="merge">{{ t('account.importModeMerge') }}</el-radio>
            <el-radio value="replace">{{ t('account.importModeReplace') }}</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <el-alert v-if="importForm.error" type="error" :title="importForm.error" :closable="false" show-icon class="gm-mb-8" />
      <template #footer>
        <el-button @click="importDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="importForm.submitting" :disabled="!importForm.text" @click="submitImport">{{ t('account.importBtn') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
</style>
