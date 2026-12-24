<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Delete, Download, Upload, Warning } from '@element-plus/icons-vue'
import { db, ensureDbReady } from '@/storage/db'
import { cacheStats, clearAccountCache, clearAllCache, invalidateCache, type CacheStats } from '@/storage/cache'
import { formatBytes } from '@/shared/format'
import { toGiteeApiError } from '@/shared/errors'
import { exportEncryptedBackup, importBackup } from '@/domain/backup'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useDownloadStore } from '@/stores/download'
import { useLogStore } from '@/stores/log'
import { useUiStore } from '@/stores/ui'
import { saveTextFile } from '@/platform/files'

const { t } = useI18n()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const downloads = useDownloadStore()
const logStore = useLogStore()
const ui = useUiStore()

const stats = ref<CacheStats>({ count: 0, bytes: 0, byResource: {} })
const statsLoading = ref(false)
const schemaVersion = ref<number | null>(null)

const clearAccountId = ref('__all__')
const clearRepo = ref('')

const exportForm = reactive({ password: '', confirm: '', includeCredentials: false, submitting: false, error: '' })
const importForm = reactive({ fileName: '', text: '', password: '', mode: 'merge' as 'merge' | 'replace', submitting: false, error: '' })
const importFileInput = ref<HTMLInputElement | null>(null)

const resourceLabels: Record<string, string> = {
  repos: 'repo.title',
  'org-repos': 'repo.org',
  repo: 'repo.detail',
  branches: 'branchTab.branches',
  tags: 'branchTab.tags',
  commits: 'commit.title',
  issues: 'issue.title',
  pulls: 'pr.title',
  releases: 'release.title',
  notifications: 'notify.title',
  readme: 'repo.readme',
  contents: 'code.code',
}

const statsRows = computed(() =>
  Object.entries(stats.value.byResource)
    .sort((a, b) => b[1].bytes - a[1].bytes)
    .map(([resource, value]) => ({ resource, label: resourceLabels[resource] ? t(resourceLabels[resource]) : resource, ...value })),
)

const hasAccounts = computed(() => accountStore.accounts.length > 0)

async function loadStats() {
  statsLoading.value = true
  try {
    stats.value = await cacheStats()
    await ensureDbReady()
    const row = await db.kv.get('schemaVersion')
    schemaVersion.value = typeof row?.value === 'number' ? row.value : null
  } finally {
    statsLoading.value = false
  }
}

function accountAlias(id: string): string {
  const acc = accountStore.accounts.find((a) => a.id === id)
  return acc ? acc.note || acc.login : id
}

async function clearCacheByAccount() {
  try {
    await ElMessageBox.confirm(t('ui.clearCacheConfirm'), t('common.confirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  const count = clearAccountId.value === '__all__' ? await clearAllCache() : await clearAccountCache(clearAccountId.value)
  ui.success(`${t('ui.clearCacheSuccess')}（${count}）`)
  await logStore.logOperation({ module: 'data', action: 'cache.clear', result: 'success', message: `清理缓存 ${count} 条`, accountId: clearAccountId.value === '__all__' ? undefined : clearAccountId.value })
  await loadStats()
}

async function clearCacheByRepo() {
  const repo = clearRepo.value.trim()
  if (!repo) {
    await clearCacheByAccount()
    return
  }
  try {
    await ElMessageBox.confirm(t('ui.clearCacheByRepoHint'), t('common.confirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  let total = 0
  for (const acc of accountStore.accounts) {
    total += await invalidateCache(acc.id, { repoFullName: repo })
  }
  ui.success(t('ui.clearCacheByRepoSuccess', { count: total }))
  await loadStats()
}

async function clearAccountData() {
  if (clearAccountId.value === '__all__' || !clearAccountId.value) {
    ui.warn(t('ui.clearCacheByAccountPlaceholder'))
    return
  }
  const id = clearAccountId.value
  try {
    await ElMessageBox.confirm(t('ui.clearAccountDataConfirm', { alias: accountAlias(id) }), t('common.confirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  await db.transaction('rw', [db.cache, db.favorites, db.fileFavorites, db.recentRepos, db.searchHistory, db.downloads], async () => {
    await db.cache.where('accountId').equals(id).delete()
    await db.favorites.where('accountId').equals(id).delete()
    await db.fileFavorites.where('accountId').equals(id).delete()
    await db.recentRepos.where('accountId').equals(id).delete()
    await db.searchHistory.where('accountId').equals(id).delete()
    await db.downloads.where('accountId').equals(id).delete()
  })
  await library.reload()
  await downloads.reloadFromDb()
  ui.success(t('ui.clearAccountDataSuccess'))
  await logStore.logOperation({ module: 'data', action: 'data.clearAccount', result: 'success', message: `清理账号本地数据：${accountAlias(id)}`, accountId: id })
  await loadStats()
}

async function doExport(forceCredentials = false) {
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
    const include = forceCredentials || exportForm.includeCredentials
    const envelope = await exportEncryptedBackup(settingsStore.settings, exportForm.password, include)
    const prefix = forceCredentials ? 'giteemate-migration' : 'giteemate-backup'
    const name = `${prefix}-${new Date().toISOString().slice(0, 10)}.json`
    const saved = await saveTextFile(name, JSON.stringify(envelope, null, 2))
    if (saved) {
      ui.success(forceCredentials ? t('ui.migrationSuccess') : t('ui.backupExportSuccess'))
      await logStore.logOperation({
        module: 'data',
        action: forceCredentials ? 'backup.migration' : 'backup.export',
        result: 'success',
        message: `${forceCredentials ? '制作迁移备份' : '导出加密备份'}：${name}（包含凭据：${include ? '是' : '否'}）`,
      })
      exportForm.password = ''
      exportForm.confirm = ''
    }
  } catch (error) {
    exportForm.error = toGiteeApiError(error).message || t('ui.backupExportFailed')
  } finally {
    exportForm.submitting = false
  }
}

function onImportFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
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
  reader.readAsText(file)
}

async function doImport() {
  importForm.error = ''
  if (!importForm.text) {
    importForm.error = t('ui.backupNoFile')
    return
  }
  importForm.submitting = true
  try {
    const summary = await importBackup(importForm.text, importForm.password, importForm.mode)
    if (summary.restoredSettings) {
      const { lock: _l, sshKnownHosts: _k, sshPassphraseSaved: _p, ...safe } = summary.restoredSettings
      settingsStore.update(safe)
      logStore.setRetention(settingsStore.settings.logRetentionMax)
    }
    await accountStore.reloadAccounts()
    await library.reload()
    await downloads.reloadFromDb()
    ui.success(t('ui.backupImportSuccess'))
    await logStore.logOperation({
      module: 'data',
      action: 'backup.import',
      result: 'success',
      message: `导入备份（${importForm.mode === 'merge' ? '合并' : '覆盖'}）：新增 ${summary.added}，更新 ${summary.updated}`,
    })
    importForm.text = ''
    importForm.fileName = ''
    importForm.password = ''
    await loadStats()
  } catch (error) {
    const apiError = toGiteeApiError(error)
    if (apiError.code === 'DECRYPT_FAILED') importForm.error = t('ui.backupWrongPassword')
    else if (apiError.code === 'VALIDATION_ERROR') importForm.error = t('ui.backupInvalidFile')
    else importForm.error = `${t('ui.backupImportFailed')}：${apiError.message}`
  } finally {
    importForm.submitting = false
  }
}

onMounted(() => {
  void library.init().then(loadStats)
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 16px">
    <!-- 缓存统计 -->
    <div class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('ui.cacheStats') }}</span>
        <el-button size="small" :loading="statsLoading" @click="loadStats"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
      </div>
      <div class="gm-flex-wrap gm-flex" style="gap: 10px">
        <span class="gm-chip primary">{{ t('ui.cacheCount', { count: stats.count }) }}</span>
        <span class="gm-chip">{{ t('ui.cacheBytes', { size: formatBytes(stats.bytes) }) }}</span>
        <span v-if="schemaVersion !== null" class="gm-chip">{{ t('ui.schemaVersion') }}: {{ schemaVersion }}</span>
      </div>
      <div v-if="!statsRows.length" class="gm-small gm-muted gm-mt-8">{{ t('ui.cacheEmpty') }}</div>
      <div v-else class="gm-table-wrap gm-mt-8">
        <table class="gm-table">
          <thead><tr><th>{{ t('ui.cacheByResource') }}</th><th>{{ t('common.total') }}</th><th>{{ t('common.size') }}</th></tr></thead>
          <tbody>
            <tr v-for="row in statsRows" :key="row.resource">
              <td>{{ row.label }} <span class="gm-small gm-tertiary">({{ row.resource }})</span></td>
              <td>{{ row.count }}</td>
              <td>{{ formatBytes(row.bytes) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 数据清理 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ui.dataSection') }}</div>
      <div class="gm-flex-col" style="gap: 14px">
        <div>
          <div class="gm-small gm-muted gm-mb-8">{{ t('ui.clearCacheByAccountHint') }}</div>
          <div class="gm-flex-wrap gm-flex">
            <el-select v-model="clearAccountId" style="width: 220px" :placeholder="t('ui.clearCacheByAccountPlaceholder')">
              <el-option :label="t('ui.allAccounts')" value="__all__" />
              <el-option v-for="acc in accountStore.accounts" :key="acc.id" :label="acc.note || acc.login" :value="acc.id" />
            </el-select>
            <el-button type="warning" plain :loading="statsLoading" @click="clearCacheByAccount"><el-icon><Delete /></el-icon><span>{{ t('ui.clearCacheByAccountBtn') }}</span></el-button>
            <el-button :disabled="!hasAccounts" @click="clearAccountData"><el-icon><Delete /></el-icon><span>{{ t('ui.clearAccountData') }}</span></el-button>
          </div>
        </div>
        <div>
          <div class="gm-small gm-muted gm-mb-8">{{ t('ui.clearCacheByRepoHint') }}</div>
          <div class="gm-flex-wrap gm-flex">
            <el-input v-model="clearRepo" :placeholder="t('ui.clearCacheByRepoPlaceholder')" style="width: 240px" clearable />
            <el-button type="warning" plain :disabled="!clearRepo.trim()" @click="clearCacheByRepo"><el-icon><Delete /></el-icon><span>{{ t('ui.clearCacheByRepoBtn') }}</span></el-button>
          </div>
        </div>
        <div class="gm-small gm-tertiary">{{ t('ui.localOnlyNote') }} {{ t('ui.aboutDataLocationDesc') }}</div>
      </div>
    </div>

    <!-- 加密备份 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ui.backupTitle') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ui.backupDesc') }}</p>
      <div class="gm-alert-banner info" style="margin-bottom: 12px">
        <el-icon><Warning /></el-icon>
        {{ t('ui.backupIncludeCredentialsHint') }} {{ t('ui.migrationDesc') }}
      </div>
      <div class="gm-form-grid">
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ui.backupPassword') }}</label>
          <el-input v-model="exportForm.password" type="password" show-password :placeholder="t('ui.backupPasswordPlaceholder')" autocomplete="new-password" />
        </div>
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ui.backupPasswordConfirm') }}</label>
          <el-input v-model="exportForm.confirm" type="password" show-password autocomplete="new-password" />
        </div>
      </div>
      <el-checkbox v-model="exportForm.includeCredentials" class="gm-mt-8">{{ t('ui.backupIncludeCredentials') }}</el-checkbox>
      <div class="gm-small gm-tertiary">{{ t('ui.backupIncludeCredentialsHint') }}</div>
      <el-alert v-if="exportForm.error" type="error" :title="exportForm.error" :closable="false" show-icon class="gm-mt-8" />
      <div class="gm-flex-wrap gm-flex gm-mt-12">
        <el-button type="primary" :loading="exportForm.submitting" @click="doExport(false)"><el-icon><Download /></el-icon><span>{{ t('ui.backupExportBtn') }}</span></el-button>
        <el-button :loading="exportForm.submitting" @click="doExport(true)"><el-icon><Download /></el-icon><span>{{ t('ui.migrationBtn') }}</span></el-button>
      </div>
    </div>

    <!-- 导入恢复 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ui.backupImportTitle') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ui.backupImportDesc') }}</p>
      <div class="gm-flex gm-mb-12">
        <input ref="importFileInput" type="file" accept=".json,application/json" style="display: none" @change="onImportFile" />
        <el-button @click="importFileInput?.click()"><el-icon><Upload /></el-icon><span>{{ t('ui.backupImportBtn') }}</span></el-button>
        <span v-if="importForm.fileName" class="gm-small gm-muted gm-ellipsis">{{ importForm.fileName }}</span>
      </div>
      <div class="gm-form-grid">
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ui.backupPassword') }}</label>
          <el-input v-model="importForm.password" type="password" show-password :placeholder="t('account.importPasswordPlaceholder')" autocomplete="off" />
        </div>
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ui.backupImportMode') }}</label>
          <el-radio-group v-model="importForm.mode">
            <el-radio value="merge">{{ t('ui.backupImportMerge') }}</el-radio>
            <el-radio value="replace">{{ t('ui.backupImportReplace') }}</el-radio>
          </el-radio-group>
        </div>
      </div>
      <el-alert v-if="importForm.error" type="error" :title="importForm.error" :closable="false" show-icon class="gm-mt-8" />
      <div class="gm-flex gm-mt-12">
        <el-button type="primary" :loading="importForm.submitting" :disabled="!importForm.text" @click="doImport">{{ t('ui.backupImportBtn') }}</el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
}
</style>
