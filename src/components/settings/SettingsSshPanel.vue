<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Key, Plus, Refresh, Delete, Connection, Warning } from '@element-plus/icons-vue'
import type { SshKey } from '@/shared/types'
import { createSshKey, deleteSshKey, fetchSshKeys } from '@/api/gitee'
import { sshFingerprint } from '@/storage/crypto'
import { getSecureStore, SSH_KEY_CONTENT_KEY, SSH_PASSPHRASE_KEY } from '@/storage/secureStore'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { chooseFile, scanSshHost, testSshConnection } from '@/platform/git'
import { desktopBridge, isDesktop } from '@/platform/types'
import StateBlock from '@/components/common/StateBlock.vue'
import CopyText from '@/components/common/CopyText.vue'

const { t } = useI18n()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const ui = useUiStore()
const logStore = useLogStore()

const keys = ref<SshKey[]>([])
const fingerprints = ref<Record<number, string>>({})
const loading = ref(false)
const error = ref('')
const errorCode = ref('')

const addDialog = ref(false)
const addForm = reactive({ title: '', key: '' })
const addSubmitting = ref(false)
const addError = ref('')

const settings = computed(() => settingsStore.settings)
const keyPath = computed({
  get: () => settingsStore.settings.sshKeyPath,
  set: (value: string) => settingsStore.update({ sshKeyPath: value }),
})
const passphrase = ref('')
const useAgent = ref(false)
const saveKeySecure = ref(false)
const savePassphrase = ref(false)
const testing = ref(false)
const testResult = ref<{ ok: boolean; output: string; errorMessage?: string } | null>(null)

const hostFingerprint = computed(() => settingsStore.settings.sshKnownHosts['gitee.com'] ?? '')
const scanDialog = ref(false)
const scanning = ref(false)
const scanResult = ref<{ host: string; fingerprint: string; keyType?: string; publicKey?: string; known: boolean; error?: string } | null>(null)
const scanError = ref('')

const recentRepo = computed(() => {
  const list = library.recentFor(accountStore.currentAccountId)
  const entry = list.find((item) => item.repo)
  return entry?.repo ?? null
})

async function loadKeys() {
  const accountId = accountStore.currentAccountId
  if (!accountId) {
    keys.value = []
    return
  }
  loading.value = true
  error.value = ''
  errorCode.value = ''
  try {
    const result = await fetchSshKeys(accountId, { page: 1, perPage: 100 })
    keys.value = result.items
    const fps: Record<number, string> = {}
    await Promise.all(
      result.items.map(async (key) => {
        fps[key.id] = key.fingerprint || (await sshFingerprint(key.key))
      }),
    )
    fingerprints.value = fps
  } catch (err) {
    const apiError = toGiteeApiError(err)
    error.value = apiError.message
    errorCode.value = apiError.code
    keys.value = []
  } finally {
    loading.value = false
  }
}

function openAdd() {
  addForm.title = ''
  addForm.key = ''
  addError.value = ''
  addDialog.value = true
}

async function submitAdd() {
  const accountId = accountStore.currentAccountId
  if (!accountId || addSubmitting.value) return
  if (!addForm.title.trim()) {
    addError.value = t('ssh.keyTitleRequired')
    return
  }
  if (!addForm.key.trim()) {
    addError.value = t('ssh.publicKeyRequired')
    return
  }
  addSubmitting.value = true
  addError.value = ''
  try {
    await createSshKey(accountId, { title: addForm.title.trim(), key: addForm.key.trim() })
    ui.success(t('ssh.addSuccess'))
    addDialog.value = false
    await logStore.logOperation({ module: 'ssh', action: 'sshkey.create', result: 'success', message: `添加 SSH 公钥：${addForm.title.trim()}`, accountId })
    await loadKeys()
  } catch (err) {
    const apiError = toGiteeApiError(err)
    addError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    addSubmitting.value = false
  }
}

async function removeKey(key: SshKey) {
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  try {
    await ElMessageBox.confirm(t('ssh.deleteKeyConfirm', { title: key.title }), t('common.dangerTitle'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
  } catch {
    return
  }
  try {
    await deleteSshKey(accountId, key.id)
    ui.success(t('ssh.deleteSuccess'))
    await logStore.logOperation({ module: 'ssh', action: 'sshkey.delete', result: 'success', message: `删除 SSH 公钥：${key.title}`, accountId })
    await loadKeys()
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

async function chooseKeyFile() {
  const file = await chooseFile(t('ssh.chooseKey'))
  if (!file) return
  keyPath.value = file
  passphrase.value = ''
  ui.info(file)
}

async function saveKeyContentIfNeeded() {
  const bridge = desktopBridge()
  if (!bridge || !saveKeySecure.value || !keyPath.value) return
  try {
    const content = await bridge.readTextFile(keyPath.value, 64 * 1024)
    if (!content.includes('PRIVATE KEY')) {
      ui.warn(t('ssh.chooseKey'))
      return
    }
    const store = getSecureStore()
    await store.set(SSH_KEY_CONTENT_KEY, content)
    ui.success(t('ssh.keySaved'))
  } catch (err) {
    ui.warn(err instanceof Error ? err.message : String(err))
  }
}

async function savePassphraseIfNeeded() {
  const store = getSecureStore()
  try {
    if (savePassphrase.value && passphrase.value) {
      await store.set(SSH_PASSPHRASE_KEY, passphrase.value)
      settingsStore.update({ sshPassphraseSaved: true })
    } else if (!savePassphrase.value && settingsStore.settings.sshPassphraseSaved) {
      await store.delete(SSH_PASSPHRASE_KEY)
      settingsStore.update({ sshPassphraseSaved: false })
    }
  } catch {
    // ignore secure storage failures
  }
}

async function scanHost() {
  scanError.value = ''
  scanning.value = true
  try {
    const result = await scanSshHost('gitee.com')
    scanResult.value = result
    if (result.error) {
      scanError.value = result.error
    } else {
      scanDialog.value = true
    }
  } catch (err) {
    scanError.value = err instanceof Error ? err.message : t('ssh.scanFailed')
  } finally {
    scanning.value = false
  }
}

async function trustScannedHost() {
  if (!scanResult.value?.fingerprint) return
  if (hostFingerprint.value && hostFingerprint.value !== scanResult.value.fingerprint) {
    try {
      await ElMessageBox.confirm(t('ssh.hostMismatchDesc'), t('ssh.hostMismatch'), {
        type: 'warning',
        confirmButtonText: t('ssh.confirmHost'),
        cancelButtonText: t('common.cancel'),
      })
    } catch {
      return
    }
  }
  settingsStore.update({ sshKnownHosts: { ...settingsStore.settings.sshKnownHosts, 'gitee.com': scanResult.value.fingerprint } })
  scanDialog.value = false
  ui.success(t('ssh.hostConfirmed'))
  await logStore.logOperation({ module: 'ssh', action: 'ssh.host.confirm', result: 'success', message: `确认 Gitee SSH 主机指纹：${scanResult.value.fingerprint}` })
}

async function clearKnownHosts() {
  try {
    await ElMessageBox.confirm(t('ssh.clearKnownHostsConfirm'), t('ssh.clearKnownHosts'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  settingsStore.update({ sshKnownHosts: {} })
  ui.success(t('ssh.knownHostsCleared'))
}

async function runTest() {
  testResult.value = null
  if (!isDesktop()) {
    ui.warn(t('ssh.desktopOnlyDesc'))
    return
  }
  if (!useAgent.value && !keyPath.value) {
    const stored = await getSecureStore().get(SSH_KEY_CONTENT_KEY).catch(() => null)
    if (!stored) {
      ui.warn(t('ssh.keyFileRequired'))
      return
    }
  }
  if (!hostFingerprint.value) {
    ui.warn(t('ssh.scanFirst'))
    void scanHost()
    return
  }
  testing.value = true
  try {
    await savePassphraseIfNeeded()
    await saveKeyContentIfNeeded()
    let effectivePassphrase = passphrase.value
    if (!effectivePassphrase && settingsStore.settings.sshPassphraseSaved) {
      effectivePassphrase = (await getSecureStore().get(SSH_PASSPHRASE_KEY).catch(() => null)) ?? ''
    }
    let keyContent: string | undefined
    if (!useAgent.value && !keyPath.value) {
      keyContent = (await getSecureStore().get(SSH_KEY_CONTENT_KEY).catch(() => null)) ?? undefined
    }
    const result = await testSshConnection({
      keyPath: useAgent.value ? undefined : keyPath.value || undefined,
      keyContent,
      passphrase: effectivePassphrase || undefined,
      useAgent: useAgent.value,
      timeoutMs: 15_000,
    })
    testResult.value = { ok: result.ok, output: result.output || result.errorMessage || '', errorMessage: result.errorMessage }
    if (result.ok) {
      ui.success(t('ssh.testSuccess'))
    } else {
      ui.error(`${t('ssh.testFailed')}：${result.errorMessage || result.errorCode || ''}`)
    }
    await logStore.logOperation({
      module: 'ssh',
      action: 'ssh.test',
      result: result.ok ? 'success' : 'failed',
      message: result.ok ? 'SSH 连接测试成功' : `SSH 连接测试失败：${result.errorMessage || result.errorCode || ''}`,
      errorCode: result.ok ? undefined : result.errorCode,
    })
  } catch (err) {
    testResult.value = { ok: false, output: '', errorMessage: err instanceof Error ? err.message : String(err) }
    ui.error(err instanceof Error ? err.message : String(err))
  } finally {
    testing.value = false
  }
}

async function clearSavedKey() {
  try {
    await getSecureStore().delete(SSH_KEY_CONTENT_KEY)
    await getSecureStore().delete(SSH_PASSPHRASE_KEY)
    settingsStore.update({ sshPassphraseSaved: false })
    ui.success(t('ssh.keyCleared'))
  } catch (err) {
    ui.error(err instanceof Error ? err.message : String(err))
  }
}

watch(
  () => accountStore.currentAccountId,
  () => {
    void loadKeys()
  },
)

onMounted(async () => {
  await library.init()
  await loadKeys()
  savePassphrase.value = settingsStore.settings.sshPassphraseSaved
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 16px">
    <!-- API 公钥 -->
    <div class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('ssh.keysTitle') }}</span>
        <div class="gm-flex">
          <el-button size="small" :loading="loading" @click="loadKeys"><el-icon><Refresh /></el-icon></el-button>
          <el-button size="small" type="primary" :disabled="!accountStore.currentAccountId" @click="openAdd"><el-icon><Plus /></el-icon><span>{{ t('ssh.addKey') }}</span></el-button>
        </div>
      </div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ssh.keysDesc') }} {{ t('ssh.scopesTitle') }}：{{ t('ssh.scopesDesc') }}</p>
      <StateBlock :loading="loading && !keys.length" :error="error" :error-code="errorCode" :empty="!loading && !error && !keys.length" :empty-text="t('ssh.noKeys')" @retry="loadKeys">
        <div class="gm-table-wrap">
          <table class="gm-table gm-table-mobile-card">
            <thead>
              <tr>
                <th>{{ t('ssh.keyTitle') }}</th>
                <th>{{ t('ssh.fingerprint') }}</th>
                <th>{{ t('ssh.createdAt') }}</th>
                <th>{{ t('ssh.usageType') }}</th>
                <th>{{ t('common.actions') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="key in keys" :key="key.id">
                <td data-label="Title">
                  <div class="gm-flex"><el-icon><Key /></el-icon><span style="font-weight: 500">{{ key.title }}</span></div>
                </td>
                <td data-label="Fingerprint">
                  <span class="gm-mono gm-small gm-break">{{ fingerprints[key.id] || t('ssh.noFingerprint') }}</span>
                </td>
                <td data-label="Added">{{ key.createdAt || t('common.noData') }}</td>
                <td data-label="Usage">{{ key.usageType || t('common.noData') }}</td>
                <td data-label="Actions">
                  <el-button size="small" type="danger" plain @click="removeKey(key)"><el-icon><Delete /></el-icon><span>{{ t('common.delete') }}</span></el-button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </StateBlock>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('ssh.generateKeyHint') }}</div>
    </div>

    <!-- 本地私钥与连接测试 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ssh.localTitle') }}</div>
      <el-alert v-if="!isDesktop()" type="info" :closable="false" show-icon :title="t('ssh.desktopOnlyTitle')" :description="t('ssh.desktopOnlyDesc')" class="gm-mb-12" />
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ssh.localDesc') }}</p>
      <div class="gm-form-grid">
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ssh.localKeyPath') }}</label>
          <div class="gm-flex">
            <el-input v-model="keyPath" :placeholder="t('ssh.localKeyPathPlaceholder')" :disabled="useAgent" />
            <el-button :disabled="!isDesktop() || useAgent" @click="chooseKeyFile">{{ t('ssh.chooseKey') }}</el-button>
          </div>
        </div>
        <div class="gm-flex-col" style="gap: 6px">
          <label class="gm-small gm-muted">{{ t('ssh.passphrase') }}（{{ t('common.optional') }}）</label>
          <el-input v-model="passphrase" type="password" show-password :placeholder="t('ssh.passphrasePlaceholder')" autocomplete="off" :disabled="useAgent" />
        </div>
      </div>
      <div class="gm-flex-col gm-mt-12" style="gap: 6px">
        <el-checkbox v-model="useAgent" :disabled="!isDesktop()">{{ t('ssh.useAgent') }}</el-checkbox>
        <div class="gm-small gm-tertiary">{{ t('ssh.sshAgentHint') }}</div>
        <el-checkbox v-model="saveKeySecure" :disabled="!isDesktop()">{{ t('ssh.saveKeySecure') }}</el-checkbox>
        <div class="gm-small gm-tertiary">{{ t('ssh.saveKeyHint') }}</div>
        <el-checkbox v-model="savePassphrase" :disabled="!isDesktop()">{{ t('ssh.savePassphrase') }}</el-checkbox>
        <div class="gm-small gm-tertiary">{{ t('ssh.passphraseStorageNote') }}</div>
      </div>
      <div class="gm-flex-wrap gm-flex gm-mt-12">
        <el-button type="primary" :loading="testing" :disabled="!isDesktop()" @click="runTest"><el-icon><Connection /></el-icon><span>{{ testing ? t('ssh.testing') : t('ssh.testConnection') }}</span></el-button>
        <el-button :disabled="!isDesktop() || scanning" :loading="scanning" @click="scanHost">{{ t('ssh.scanHost') }}</el-button>
        <el-button @click="clearSavedKey">{{ t('ssh.keyCleared') }}</el-button>
      </div>
      <div v-if="testResult" class="gm-mt-12">
        <el-alert :type="testResult.ok ? 'success' : 'error'" :closable="false" show-icon :title="testResult.ok ? t('ssh.testSuccess') : t('ssh.testFailed')" :description="testResult.ok ? undefined : (testResult.errorMessage || t('ssh.passphraseWrongHint'))" />
        <pre v-if="testResult.output" class="gm-code-inline gm-mt-8" style="display: block; padding: 8px 10px; white-space: pre-wrap; word-break: break-word">{{ testResult.output }}</pre>
      </div>
      <div v-if="testResult && !testResult.ok" class="gm-small gm-tertiary gm-mt-8">{{ t('ssh.authFailedHint') }}</div>
    </div>

    <!-- 主机指纹 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ssh.hostKeyTitle') }}</div>
      <div v-if="hostFingerprint" class="gm-flex-wrap gm-flex">
        <span class="gm-chip success">{{ t('ssh.hostFingerprintKnown') }}</span>
        <span class="gm-mono" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ hostFingerprint }}</span>
        <CopyText :text="hostFingerprint" icon-only />
        <el-button size="small" text type="danger" @click="clearKnownHosts">{{ t('ssh.clearKnownHosts') }}</el-button>
      </div>
      <div v-else class="gm-flex-wrap gm-flex">
        <span class="gm-chip warning">{{ t('ssh.hostFingerprintNew') }}</span>
        <span class="gm-small gm-muted">{{ t('ssh.scanHostDesc') }}</span>
        <el-button size="small" :disabled="!isDesktop()" :loading="scanning" @click="scanHost">{{ t('ssh.scanHost') }}</el-button>
      </div>
      <div v-if="scanError" class="gm-alert-banner danger gm-mt-8"><el-icon><Warning /></el-icon>{{ t('ssh.scanFailed') }}：{{ scanError }}</div>
    </div>

    <!-- 远程地址 -->
    <div class="gm-card">
      <div class="gm-card-title">{{ t('ssh.remoteUrlsTitle') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ssh.remoteUrlsDesc') }}</p>
      <template v-if="recentRepo">
        <div class="gm-small gm-muted gm-mb-8">{{ recentRepo.fullName }}</div>
        <div class="gm-flex-col" style="gap: 8px">
          <div class="gm-flex">
            <span class="gm-chip">HTTPS</span>
            <span class="gm-mono gm-small gm-break gm-grow">{{ recentRepo.cloneUrl }}</span>
            <CopyText :text="recentRepo.cloneUrl" icon-only />
          </div>
          <div v-if="recentRepo.sshUrl" class="gm-flex">
            <span class="gm-chip">SSH</span>
            <span class="gm-mono gm-small gm-break gm-grow">{{ recentRepo.sshUrl }}</span>
            <CopyText :text="recentRepo.sshUrl" icon-only />
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mt-8">{{ t('ssh.remoteUrlsDesc') }}（{{ t('git.localPath') }}：{{ t('git.setRemoteUrl') }}）</div>
      </template>
      <div v-else class="gm-small gm-muted">{{ t('dashboard.sectionRecentEmpty') }}</div>
    </div>

    <!-- 添加公钥 -->
    <el-dialog v-model="addDialog" :title="t('ssh.addKey')" width="620px" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="submitAdd">
        <el-form-item :label="t('ssh.keyTitle')" required><el-input v-model="addForm.title" :placeholder="t('ssh.keyTitlePlaceholder')" maxlength="80" /></el-form-item>
        <el-form-item :label="t('ssh.publicKey')" required><el-input v-model="addForm.key" type="textarea" :rows="5" :placeholder="t('ssh.publicKeyPlaceholder')" /></el-form-item>
        <el-alert v-if="addError" type="error" :title="addError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="addDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="addSubmitting" native-type="submit">{{ t('common.add') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 主机指纹确认 -->
    <el-dialog v-model="scanDialog" :title="t('ssh.confirmHostTitle')" width="560px">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('ssh.confirmHostDesc') }}</p>
      <div v-if="scanResult" class="gm-flex-col" style="gap: 8px">
        <div><span class="gm-chip">{{ scanResult.keyType || 'SSH' }}</span> <span class="gm-small gm-muted">gitee.com</span></div>
        <div class="gm-mono gm-break" style="font-size: 13px; padding: 8px; border: 1px solid var(--gm-border); border-radius: 6px; background: var(--gm-surface-2)">{{ scanResult.fingerprint }}</div>
        <div v-if="hostFingerprint && hostFingerprint !== scanResult.fingerprint" class="gm-alert-banner danger"><el-icon><Warning /></el-icon>{{ t('ssh.hostMismatchDesc') }}</div>
        <details v-if="scanResult.publicKey" class="gm-small">
          <summary class="gm-muted" style="cursor: pointer">{{ t('ssh.publicKey') }}</summary>
          <pre style="white-space: pre-wrap; word-break: break-all; margin: 6px 0 0" class="gm-mono">{{ scanResult.publicKey }}</pre>
        </details>
      </div>
      <template #footer>
        <el-button @click="scanDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="trustScannedHost">{{ t('ssh.confirmHost') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}
</style>
