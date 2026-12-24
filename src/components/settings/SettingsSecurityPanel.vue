<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox as MessageBox } from 'element-plus'
import { Lock, Unlock, Key, Warning, CircleCheck, CircleClose, Delete } from '@element-plus/icons-vue'
import { clearAllCache } from '@/storage/cache'
import { useSettingsStore } from '@/stores/settings'
import { useAccountStore } from '@/stores/account'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { useDownloadStore } from '@/stores/download'
import { useLibraryStore } from '@/stores/library'
import { isAndroid } from '@/platform/types'

const { t } = useI18n()
const settingsStore = useSettingsStore()
const accountStore = useAccountStore()
const ui = useUiStore()
const logStore = useLogStore()
const downloads = useDownloadStore()
const library = useLibraryStore()

const lock = computed(() => settingsStore.settings.lock)
const lockEnabled = computed(() => lock.value.enabled && !!lock.value.hash)

const dialogMode = ref<'' | 'enable' | 'change' | 'disable'>('')
const dialogVisible = computed({
  get: () => dialogMode.value !== '',
  set: (value: boolean) => {
    if (!value) dialogMode.value = ''
  },
})
const form = reactive({
  mode: 'pin' as 'pin' | 'password',
  current: '',
  secret: '',
  confirm: '',
  autoLock: 'background' as 'background' | 'minutes' | 'manual',
  timeoutMinutes: 5,
})
const submitting = ref(false)
const dialogError = ref('')

const dialogTitle = computed(() => {
  if (dialogMode.value === 'enable') return t('ui.lockEnableTitle')
  if (dialogMode.value === 'change') return t('ui.lockChangeTitle')
  return t('ui.lockDisable')
})

function openEnable() {
  form.mode = lock.value.mode
  form.current = ''
  form.secret = ''
  form.confirm = ''
  form.autoLock = lock.value.autoLock
  form.timeoutMinutes = lock.value.timeoutMinutes
  dialogError.value = ''
  dialogMode.value = 'enable'
}
function openChange() {
  form.current = ''
  form.secret = ''
  form.confirm = ''
  dialogError.value = ''
  dialogMode.value = 'change'
}
function openDisable() {
  form.current = ''
  dialogError.value = ''
  dialogMode.value = 'disable'
}

async function submitDialog() {
  if (submitting.value) return
  dialogError.value = ''
  submitting.value = true
  try {
    if (dialogMode.value === 'enable') {
      if (!form.secret.trim()) throw new Error('PIN_INVALID')
      if (form.secret !== form.confirm) throw new Error('LOCK_MISMATCH')
      await settingsStore.enableLock({ mode: form.mode, secret: form.secret, autoLock: form.autoLock, timeoutMinutes: form.timeoutMinutes })
      ui.success(t('ui.lockEnableSuccess'))
      await logStore.logOperation({ module: 'security', action: 'lock.enable', result: 'success', message: `开启应用锁（${form.mode}，自动锁定：${form.autoLock}）` })
      dialogMode.value = ''
    } else if (dialogMode.value === 'change') {
      if (!form.current) throw new Error('LOCK_SECRET_WRONG')
      if (!form.secret.trim()) throw new Error('PIN_INVALID')
      if (form.secret !== form.confirm) throw new Error('LOCK_MISMATCH')
      await settingsStore.changeLockSecret(form.current, form.secret)
      ui.success(t('ui.lockChangeSuccess'))
      await logStore.logOperation({ module: 'security', action: 'lock.change', result: 'success', message: '修改应用锁凭据' })
      dialogMode.value = ''
    } else if (dialogMode.value === 'disable') {
      const ok = await settingsStore.disableLock(form.current)
      if (!ok) throw new Error('LOCK_SECRET_WRONG')
      ui.success(t('ui.lockDisableSuccess'))
      await logStore.logOperation({ module: 'security', action: 'lock.disable', result: 'success', message: '关闭应用锁' })
      dialogMode.value = ''
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message === 'LOCK_MISMATCH') dialogError.value = t('ui.lockSecretMismatch')
    else if (message === 'PIN_INVALID') dialogError.value = t('error.PIN_INVALID')
    else if (message === 'PASSWORD_TOO_SHORT') dialogError.value = t('error.PASSWORD_TOO_SHORT')
    else if (message === 'LOCK_SECRET_WRONG') dialogError.value = t('error.LOCK_SECRET_WRONG')
    else dialogError.value = message
  } finally {
    submitting.value = false
  }
}

async function updateAutoLock(value: 'background' | 'minutes' | 'manual') {
  await settingsStore.updateLockOptions({ autoLock: value })
  ui.success(t('ui.autoLockSaved'))
}

async function updateTimeout(value: number | undefined) {
  const minutes = Math.max(1, Math.min(240, Number(value) || 5))
  await settingsStore.updateLockOptions({ timeoutMinutes: minutes })
  ui.success(t('ui.autoLockSaved'))
}

function lockNow() {
  settingsStore.lock()
}

/* 隐私与安全 */
const privacyModel = computed({
  get: () => settingsStore.settings.privacyMode,
  set: (value: boolean) => {
    settingsStore.update({ privacyMode: value })
    ui.success(value ? t('ui.privacyEnabled') : t('ui.privacyDisabled'))
  },
})

const secureScreenModel = computed({
  get: () => settingsStore.settings.secureScreen,
  set: (value: boolean) => {
    settingsStore.update({ secureScreen: value })
    const bridge = typeof window !== 'undefined' ? window.giteeMateAndroid : undefined
    if (bridge) bridge.setSecureFlag(value)
  },
})

interface CheckResult {
  label: string
  ok: boolean | null
  detail: string
}
const checks = ref<CheckResult[]>([])
const checking = ref(false)

function runSecurityCheck() {
  checking.value = true
  const results: CheckResult[] = []
  try {
    const bridge = typeof window !== 'undefined' ? window.giteeMateAndroid : undefined
    if (bridge) {
      const rooted = bridge.isRooted()
      results.push({ label: t('ui.secRoot'), ok: !rooted, detail: rooted ? t('ui.secRisk') : t('ui.secSafe') })
      const debugging = bridge.isDebugging()
      results.push({ label: t('ui.secDebug'), ok: !debugging, detail: debugging ? t('ui.secRisk') : t('ui.secSafe') })
      results.push({ label: t('ui.secScreenFlag'), ok: settingsStore.settings.secureScreen, detail: settingsStore.settings.secureScreen ? t('common.enabled') : t('common.disabled') })
    } else {
      results.push({
        label: t('ui.secBasic'),
        ok: window.isSecureContext || location.protocol === 'file:',
        detail: window.isSecureContext ? `${location.protocol}//${location.host || 'local'}` : location.protocol,
      })
      results.push({ label: 'Web Crypto', ok: !!globalThis.crypto?.subtle, detail: globalThis.crypto?.subtle ? 'AES-GCM / PBKDF2' : 'unavailable' })
      results.push({ label: 'IndexedDB', ok: typeof indexedDB !== 'undefined', detail: typeof indexedDB !== 'undefined' ? 'ok' : 'unavailable' })
      results.push({
        label: 'Desktop safeStorage',
        ok: typeof window !== 'undefined' && !!window.giteeMateDesktop,
        detail: typeof window !== 'undefined' && window.giteeMateDesktop ? t('ssh.hostFingerprintKnown') : t('ui.securityCheckDesktopNote'),
      })
    }
  } catch (error) {
    results.push({ label: t('ui.securityCheck'), ok: false, detail: error instanceof Error ? error.message : String(error) })
  }
  checks.value = results
  checking.value = false
}

/* 凭据清理 */
async function confirmDanger(message: string, title: string): Promise<boolean> {
  try {
    await MessageBox.confirm(message, title, {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
    return true
  } catch {
    return false
  }
}

async function clearTokens() {
  if (!(await confirmDanger(t('ui.clearTokensConfirm'), t('ui.clearTokens')))) return
  await accountStore.clearAllTokens()
  ui.success(t('ui.clearTokensSuccess'))
}

async function clearCache() {
  if (!(await confirmDanger(t('ui.clearCacheConfirm'), t('common.confirmTitle')))) return
  await clearAllCache()
  ui.success(t('ui.clearCacheSuccess'))
}

async function clearLogs() {
  if (!(await confirmDanger(t('logs.clearAllConfirm'), t('ui.clearLogs')))) return
  await logStore.clear({ all: true })
  ui.success(t('logs.clearSuccess'))
}

async function clearDownloads() {
  if (!(await confirmDanger(t('ui.clearDownloadsConfirm'), t('ui.clearDownloads')))) return
  await downloads.clearAllRecords()
  ui.success(t('ui.clearDownloadsSuccess'))
}

async function clearEverything() {
  if (!(await confirmDanger(`${t('ui.clearEverythingConfirm')}\n${t('ui.clearEverythingHint')}`, t('ui.clearEverything')))) return
  await settingsStore.resetAllLocalData()
}

watch(
  () => settingsStore.settings.secureScreen,
  (value) => {
    if (isAndroid() && typeof window !== 'undefined' && window.giteeMateAndroid) {
      window.giteeMateAndroid.setSecureFlag(value)
    }
  },
)
</script>

<template>
  <div class="gm-flex-col" style="gap: 16px">
    <!-- 应用锁 -->
    <div class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('ui.appLock') }}</span>
        <span class="gm-chip" :class="lockEnabled ? 'success' : 'info'">{{ lockEnabled ? t('common.enabled') : t('common.disabled') }}</span>
      </div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ui.appLockDesc') }}</p>
      <div class="gm-flex-wrap gm-flex">
        <el-button v-if="!lockEnabled" type="primary" @click="openEnable"><el-icon><Lock /></el-icon><span>{{ t('ui.lockEnable') }}</span></el-button>
        <template v-else>
          <el-button @click="openChange"><el-icon><Key /></el-icon><span>{{ t('ui.lockChange') }}</span></el-button>
          <el-button type="danger" plain @click="openDisable"><el-icon><Unlock /></el-icon><span>{{ t('ui.lockDisable') }}</span></el-button>
          <el-button @click="lockNow"><el-icon><Lock /></el-icon><span>{{ t('ui.lockManualLock') }}</span></el-button>
        </template>
      </div>
      <div v-if="lockEnabled" class="gm-form-grid gm-mt-12">
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ui.lockAutoLock') }}</label>
          <el-select :model-value="lock.autoLock" @update:model-value="updateAutoLock">
            <el-option :label="t('ui.lockAutoBackground')" value="background" />
            <el-option :label="t('ui.lockAutoMinutes')" value="minutes" />
            <el-option :label="t('ui.lockAutoManual')" value="manual" />
          </el-select>
        </div>
        <div v-if="lock.autoLock === 'minutes'" class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ui.lockTimeout') }}</label>
          <el-input-number :model-value="lock.timeoutMinutes" :min="1" :max="240" @update:model-value="(v: number | undefined) => updateTimeout(v)" />
        </div>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('ui.bruteForceNote') }} {{ t('ui.lockForgotHint') }}</div>
    </div>

    <!-- 隐私模式 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ui.tabSecurity') }}</div>
      <div class="gm-flex-between">
        <div class="gm-grow">
          <div style="font-weight: 500">{{ t('ui.privacyMode') }}</div>
          <div class="gm-small gm-muted">{{ t('ui.privacyModeHint') }}</div>
        </div>
        <el-switch v-model="privacyModel" />
      </div>
    </div>

    <!-- 安全检测 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ui.securityCheckTitle') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ui.securityCheckDesc') }}</p>
      <div class="gm-flex-between" style="margin-bottom: 10px">
        <div class="gm-grow">
          <div style="font-weight: 500">{{ t('ui.screenshotProtection') }}</div>
          <div class="gm-small gm-muted">{{ isAndroid() ? t('ui.screenshotProtectionDesc') : t('ui.screenshotProtectionAndroid') }}</div>
        </div>
        <el-switch v-model="secureScreenModel" :disabled="!isAndroid()" />
      </div>
      <el-button :loading="checking" @click="runSecurityCheck"><el-icon><CircleCheck /></el-icon><span>{{ t('ui.securityCheckRun') }}</span></el-button>
      <div v-if="checks.length" class="gm-mt-12 gm-flex-col" style="gap: 8px">
        <div class="gm-small gm-tertiary">{{ t('ui.securityCheckResult') }}</div>
        <div v-for="(check, idx) in checks" :key="idx" class="gm-list-row" style="padding: 8px 10px; align-items: center">
          <el-icon :style="check.ok === false ? 'color: var(--gm-danger)' : check.ok ? 'color: var(--gm-success)' : 'color: var(--gm-text-tertiary)'">
            <component :is="check.ok === false ? CircleClose : CircleCheck" />
          </el-icon>
          <span class="gm-grow">{{ check.label }}</span>
          <span class="gm-small gm-muted" style="text-align: right; word-break: break-word">{{ check.detail }}</span>
        </div>
        <div class="gm-small gm-tertiary">{{ isAndroid() ? t('ui.securityCheckDesc') : t('ui.securityCheckDesktopNote') }}</div>
      </div>
    </div>

    <!-- 凭据与数据清理 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ui.credentialCleanup') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ui.credentialCleanupDesc') }}</p>
      <div class="gm-flex-wrap gm-flex">
        <el-button type="warning" plain @click="clearTokens"><el-icon><Key /></el-icon><span>{{ t('ui.clearTokens') }}</span></el-button>
        <el-button @click="clearCache"><el-icon><Delete /></el-icon><span>{{ t('ui.clearCache') }}</span></el-button>
        <el-button @click="clearLogs"><el-icon><Delete /></el-icon><span>{{ t('ui.clearLogs') }}</span></el-button>
        <el-button @click="clearDownloads"><el-icon><Delete /></el-icon><span>{{ t('ui.clearDownloads') }}</span></el-button>
        <el-button type="danger" @click="clearEverything"><el-icon><Warning /></el-icon><span>{{ t('ui.clearEverything') }}</span></el-button>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('ui.clearEverythingHint') }} {{ t('ui.tokenStorageNote') }}</div>
    </div>

    <!-- 应用锁弹窗 -->
    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="460px" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="submitDialog">
        <template v-if="dialogMode === 'enable'">
          <el-form-item :label="t('ui.lockMode')">
            <el-radio-group v-model="form.mode">
              <el-radio value="pin">{{ t('ui.lockModePin') }}</el-radio>
              <el-radio value="password">{{ t('ui.lockModePassword') }}</el-radio>
            </el-radio-group>
          </el-form-item>
          <div class="gm-small gm-muted">{{ form.mode === 'pin' ? t('ui.lockPinHint') : t('ui.lockPasswordHint') }}</div>
        </template>
        <el-form-item v-if="dialogMode === 'enable' || dialogMode === 'change'" :label="dialogMode === 'change' ? t('ui.lockNewSecret') : (form.mode === 'pin' ? t('ui.lockPin') : t('ui.lockPassword'))" required>
          <el-input v-model="form.secret" type="password" show-password :placeholder="form.mode === 'pin' ? t('ui.lockPinPlaceholder') : t('ui.lockPasswordPlaceholder')" autocomplete="new-password" />
        </el-form-item>
        <el-form-item v-if="dialogMode === 'enable' || dialogMode === 'change'" :label="t('ui.lockConfirmSecret')" required>
          <el-input v-model="form.confirm" type="password" show-password :placeholder="t('ui.lockConfirmPlaceholder')" autocomplete="new-password" />
        </el-form-item>
        <el-form-item v-if="dialogMode === 'change' || dialogMode === 'disable'" :label="t('ui.lockCurrentSecret')" required>
          <el-input v-model="form.current" type="password" show-password autocomplete="off" />
        </el-form-item>
        <template v-if="dialogMode === 'enable'">
          <div class="gm-form-grid">
            <el-form-item :label="t('ui.lockAutoLock')">
              <el-select v-model="form.autoLock">
                <el-option :label="t('ui.lockAutoBackground')" value="background" />
                <el-option :label="t('ui.lockAutoMinutes')" value="minutes" />
                <el-option :label="t('ui.lockAutoManual')" value="manual" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="form.autoLock === 'minutes'" :label="t('ui.lockTimeout')">
              <el-input-number v-model="form.timeoutMinutes" :min="1" :max="240" />
            </el-form-item>
          </div>
        </template>
        <el-alert v-if="dialogError" type="error" :title="dialogError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-small gm-tertiary gm-mb-12">{{ t('ui.lockVerifyHint') }}</div>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="dialogVisible = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="submitting" native-type="submit">{{ dialogMode === 'disable' ? t('ui.lockDisable') : t('common.confirm') }}</el-button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
</style>
