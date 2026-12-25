<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, FolderOpened, Document, Lock } from '@element-plus/icons-vue'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { useDownloadStore } from '@/stores/download'
import { useLocalGitStore } from '@/stores/localGit'
import { chooseDirectory } from '@/platform/git'
import { isDesktop, desktopBridge } from '@/platform/types'
import { formatDateTime } from '@/shared/format'
import SettingsSshPanel from '@/components/settings/SettingsSshPanel.vue'
import SettingsDataPanel from '@/components/settings/SettingsDataPanel.vue'
import SettingsSecurityPanel from '@/components/settings/SettingsSecurityPanel.vue'
import brandLogo from '@/assets/logo.png'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const settingsStore = useSettingsStore()
const ui = useUiStore()
const logStore = useLogStore()
const downloads = useDownloadStore()
const localGit = useLocalGitStore()

type TabKey = 'general' | 'appearance' | 'downloads' | 'git' | 'security' | 'data' | 'logs' | 'about'
const tabs: Array<{ key: TabKey; labelKey: string; icon: string }> = [
  { key: 'general', labelKey: 'ui.tabGeneral', icon: 'Setting' },
  { key: 'appearance', labelKey: 'ui.tabAppearance', icon: 'Brush' },
  { key: 'downloads', labelKey: 'ui.tabDownloads', icon: 'Download' },
  { key: 'git', labelKey: 'ui.tabGit', icon: 'Connection' },
  { key: 'security', labelKey: 'ui.tabSecurity', icon: 'Lock' },
  { key: 'data', labelKey: 'ui.tabData', icon: 'Coin' },
  { key: 'logs', labelKey: 'ui.tabLogs', icon: 'Document' },
  { key: 'about', labelKey: 'ui.tabAbout', icon: 'InfoFilled' },
]
const activeTab = ref<TabKey>('general')

watch(
  () => route.query.tab,
  (tab) => {
    const value = String(tab ?? '')
    if (tabs.some((item) => item.key === value)) activeTab.value = value as TabKey
  },
  { immediate: true },
)
watch(activeTab, (tab) => {
  void router.replace({ path: '/settings', query: { tab } })
})

const settings = computed(() => settingsStore.settings)
const desktop = isDesktop()

/* 通用 */
const localeModel = computed({
  get: () => settingsStore.settings.locale,
  set: (v: 'zh-CN' | 'en-US') => settingsStore.setLocale(v),
})
const pageSizeModel = computed({
  get: () => settingsStore.settings.pageSize,
  set: (v: number | undefined) => settingsStore.update({ pageSize: Math.max(5, Math.min(100, Number(v) || 20)) }),
})
const cacheTtlModel = computed({
  get: () => settingsStore.settings.cacheTtlMinutes,
  set: (v: number | undefined) => settingsStore.update({ cacheTtlMinutes: Math.max(0, Math.min(1440, Number(v) || 0)) }),
})
const retentionModel = computed({
  get: () => settingsStore.settings.logRetentionMax,
  set: (v: number | undefined) => {
    const val = Math.max(100, Math.min(20000, Number(v) || 3000))
    settingsStore.update({ logRetentionMax: val })
    logStore.setRetention(val)
  },
})

/* 外观 */
const darkTheme = computed(() => settingsStore.effectiveTheme === 'dark')

/* 下载 */
const chooseDownloadDir = async () => {
  const dir = await chooseDirectory(t('ui.chooseDownloadDir'), settingsStore.settings.downloadDir || undefined)
  if (dir) settingsStore.update({ downloadDir: dir })
}
const clearDownloadRecords = async () => {
  try {
    await ElMessageBox.confirm(t('ui.clearDownloadsConfirm'), t('ui.clearDownloads'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  await downloads.clearAllRecords()
  ui.success(t('ui.clearDownloadsSuccess'))
}

/* Git */
const gitPathModel = computed({
  get: () => settingsStore.settings.gitPath,
  set: (value: string) => settingsStore.update({ gitPath: value || 'git' }),
})
const gitProxyModel = computed({
  get: () => settingsStore.settings.gitProxy,
  set: (value: string) => settingsStore.update({ gitProxy: value.trim() }),
})
async function checkGit() {
  const env = await localGit.checkEnv()
  if (env?.gitInstalled) ui.success(`${env.gitVersion || t('git.gitInstalled')}${env.sshVersion ? ` · ${env.sshVersion}` : ''}`)
  else ui.warn(env?.error || t('git.gitNotInstalled'))
}

/* 日志与诊断 */
const includeRepoNamesModel = computed({
  get: () => settingsStore.settings.includeRepoNamesInDiagnostics,
  set: (value: boolean) => settingsStore.update({ includeRepoNamesInDiagnostics: value }),
})

const appVersion = __APP_VERSION__
const manualLock = () => settingsStore.lock()

onMounted(() => {
  if (desktop) void localGit.checkEnv()
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('nav.settings') }}</h2>
        <p class="gm-page-subtitle">{{ t('ui.generalDesc') }}</p>
      </div>
      <div class="gm-page-actions">
        <el-button v-if="settingsStore.lockEnabled" @click="manualLock"><el-icon><Lock /></el-icon><span>{{ t('ui.lockManualLock') }}</span></el-button>
      </div>
    </div>

    <div class="gm-card gm-card-flush">
      <div class="gm-tabs" style="padding: 0 8px" role="tablist">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          class="gm-tab"
          :class="{ active: activeTab === tab.key }"
          role="tab"
          :aria-selected="activeTab === tab.key"
          @click="activeTab = tab.key"
        >
          <el-icon><component :is="tab.icon" /></el-icon>
          <span>{{ t(tab.labelKey) }}</span>
        </button>
      </div>
    </div>

    <!-- 通用 -->
    <template v-if="activeTab === 'general'">
      <div class="gm-card">
        <div class="gm-card-title">{{ t('ui.general') }}</div>
        <div class="gm-form-grid">
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.language') }}</label>
            <el-select v-model="localeModel">
              <el-option :label="t('ui.langZh')" value="zh-CN" />
              <el-option :label="t('ui.langEn')" value="en-US" />
            </el-select>
            <div class="gm-small gm-tertiary">{{ t('ui.generalDesc') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.pageSize') }}</label>
            <el-input-number v-model="pageSizeModel" :min="5" :max="100" :step="5" />
            <div class="gm-small gm-tertiary">{{ t('ui.pageSizeHint') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.cacheTtl') }}</label>
            <el-input-number v-model="cacheTtlModel" :min="0" :max="1440" />
            <div class="gm-small gm-tertiary">{{ t('ui.cacheTtlHint') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.logsRetention') }}</label>
            <el-input-number v-model="retentionModel" :min="100" :max="20000" :step="100" />
            <div class="gm-small gm-tertiary">{{ t('ui.logsRetentionHint') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.multiTabMode') }}</label>
            <el-switch :model-value="settings.multiTab" @update:model-value="(v: any) => settingsStore.update({ multiTab: !!v })" />
            <div class="gm-small gm-tertiary">{{ t('ui.multiTabModeHint') }}</div>
          </div>
        </div>
        <div class="gm-flex-wrap gm-flex gm-mt-16">
          <el-button @click="router.push('/notifications')"><el-icon><Bell /></el-icon><span>{{ t('ui.notificationsPrefsLink') }}</span></el-button>
          <el-button @click="router.push('/logs')"><el-icon><Document /></el-icon><span>{{ t('nav.logs') }}</span></el-button>
        </div>
        <div class="gm-small gm-tertiary gm-mt-12">{{ t('ui.localOnlyNote') }}</div>
      </div>
    </template>

    <!-- 外观 -->
    <template v-else-if="activeTab === 'appearance'">
      <div class="gm-card">
        <div class="gm-card-title">{{ t('ui.appearance') }}</div>
        <div class="gm-form-grid">
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.theme') }}</label>
            <el-radio-group :model-value="settings.theme" @update:model-value="(v: any) => settingsStore.setTheme(v)">
              <el-radio value="light">{{ t('ui.themeLight') }}</el-radio>
              <el-radio value="dark">{{ t('ui.themeDark') }}</el-radio>
              <el-radio value="system">{{ t('ui.themeSystem') }}</el-radio>
            </el-radio-group>
            <div class="gm-small gm-tertiary">{{ darkTheme ? t('ui.themeDark') : t('ui.themeLight') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.density') }}</label>
            <el-radio-group :model-value="settings.density" @update:model-value="(v: any) => settingsStore.update({ density: v })">
              <el-radio value="comfortable">{{ t('ui.densityComfortable') }}</el-radio>
              <el-radio value="compact">{{ t('ui.densityCompact') }}</el-radio>
            </el-radio-group>
            <div class="gm-small gm-tertiary">{{ t('ui.densityHint') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.fontSize') }}</label>
            <el-radio-group :model-value="settings.fontSize" @update:model-value="(v: any) => settingsStore.update({ fontSize: v })">
              <el-radio value="small">{{ t('ui.fontSizeSmall') }}</el-radio>
              <el-radio value="medium">{{ t('ui.fontSizeMedium') }}</el-radio>
              <el-radio value="large">{{ t('ui.fontSizeLarge') }}</el-radio>
            </el-radio-group>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.sidebarCollapsed') }}</label>
            <el-switch :model-value="settings.sidebarCollapsed" @update:model-value="(v: any) => settingsStore.update({ sidebarCollapsed: !!v })" />
            <div class="gm-small gm-tertiary">{{ t('ui.sidebarCollapsedHint') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('ui.privacyMode') }}</label>
            <el-switch :model-value="settings.privacyMode" @update:model-value="(v: any) => settingsStore.update({ privacyMode: !!v })" />
            <div class="gm-small gm-tertiary">{{ t('ui.privacyModeHint') }}</div>
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mt-12">{{ t('ui.accessibilityHint') }}</div>
      </div>
    </template>

    <!-- 下载 -->
    <template v-else-if="activeTab === 'downloads'">
      <div class="gm-card">
        <div class="gm-card-title">{{ t('ui.downloadsSection') }}</div>
        <div class="gm-flex-col" style="gap: 14px">
          <div class="gm-flex-between">
            <div class="gm-grow">
              <div style="font-weight: 500">{{ t('download.askDownloadPathLabel') }}</div>
              <div class="gm-small gm-muted">{{ t('download.askDownloadPathHint') }}</div>
            </div>
            <el-switch :model-value="settings.askDownloadPath" :disabled="!desktop" @update:model-value="(v: any) => settingsStore.update({ askDownloadPath: !!v })" />
          </div>
          <div>
            <div class="gm-small gm-muted gm-mb-8">{{ t('download.defaultDir') }}（{{ t('download.defaultDirHint') }}）</div>
            <div class="gm-flex">
              <el-input :model-value="settings.downloadDir" readonly :placeholder="t('download.defaultDirHint')" />
              <el-button :disabled="!desktop" @click="chooseDownloadDir"><el-icon><FolderOpened /></el-icon><span>{{ t('download.chooseDownloadDir') }}</span></el-button>
              <el-button v-if="settings.downloadDir" :disabled="!desktop" @click="settingsStore.update({ downloadDir: '' })">{{ t('common.clear') }}</el-button>
            </div>
            <div v-if="!desktop" class="gm-small gm-tertiary gm-mt-8">{{ t('download.browserSaveHint') }}</div>
          </div>
          <div class="gm-flex-between">
            <div class="gm-grow">
              <div style="font-weight: 500">{{ t('download.concurrentLabel') }}</div>
              <div class="gm-small gm-muted">{{ t('download.concurrentHint') }}</div>
            </div>
            <el-input-number :model-value="settings.concurrentDownloads" :min="1" :max="5" @update:model-value="(v: number | undefined) => settingsStore.update({ concurrentDownloads: Math.max(1, Math.min(5, Number(v) || 2)) })" />
          </div>
          <div class="gm-flex-between">
            <div class="gm-grow">
              <div style="font-weight: 500">{{ t('download.autoResumeLabel') }}</div>
              <div class="gm-small gm-muted">{{ t('download.autoResumeHint') }}</div>
            </div>
            <el-switch :model-value="settings.autoResumeDownloads" :disabled="!desktop" @update:model-value="(v: any) => settingsStore.update({ autoResumeDownloads: !!v })" />
          </div>
          <div class="gm-flex-between">
            <div class="gm-grow">
              <div style="font-weight: 500">{{ t('download.dedupeLabel') }}</div>
              <div class="gm-small gm-muted">{{ t('download.dedupeHint') }}</div>
            </div>
            <el-switch :model-value="settings.defaultDedupeDownloads" disabled />
          </div>
          <div class="gm-flex-wrap gm-flex">
            <el-button @click="ui.toggleDownloadPanel(true)"><el-icon><Download /></el-icon><span>{{ t('download.title') }}</span></el-button>
            <el-button @click="clearDownloadRecords"><el-icon><Delete /></el-icon><span>{{ t('ui.clearDownloads') }}</span></el-button>
          </div>
        </div>
      </div>
    </template>

    <!-- Git 与 SSH -->
    <template v-else-if="activeTab === 'git'">
      <div class="gm-card">
        <div class="gm-card-title">
          <span>{{ t('git.envTitle') }}</span>
          <el-button size="small" :loading="localGit.envLoading" @click="checkGit"><el-icon><Refresh /></el-icon><span>{{ t('git.recheck') }}</span></el-button>
        </div>
        <el-alert v-if="!desktop" type="info" :closable="false" show-icon :title="t('git.localOnlyNotice')" class="gm-mb-12" />
        <div class="gm-flex-wrap gm-flex" style="gap: 8px; margin-bottom: 12px">
          <span class="gm-chip" :class="localGit.env?.gitInstalled ? 'success' : 'danger'">
            {{ localGit.env?.gitInstalled ? t('git.gitInstalled') : t('git.gitNotInstalled') }}
          </span>
          <span v-if="localGit.env?.gitVersion" class="gm-chip">{{ t('git.gitVersion') }}: {{ localGit.env.gitVersion }}</span>
          <span class="gm-chip" :class="localGit.env?.sshInstalled ? 'success' : 'info'">
            {{ localGit.env?.sshVersion ? `${t('git.sshVersion')}: ${localGit.env.sshVersion}` : t('git.sshNotInstalled') }}
          </span>
        </div>
        <div class="gm-form-grid">
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('git.gitPathSetting') }}</label>
            <el-input v-model="gitPathModel" placeholder="git" />
            <div class="gm-small gm-tertiary">{{ t('git.envHint') }}</div>
          </div>
          <div class="gm-flex-col" style="gap: 6px">
            <label class="gm-small gm-muted">{{ t('git.remotes') }} HTTPS_PROXY / HTTP_PROXY</label>
            <el-input v-model="gitProxyModel" placeholder="http://127.0.0.1:7890" />
            <div class="gm-small gm-tertiary">{{ t('git.envHint') }}</div>
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mt-8" v-if="localGit.env?.error">{{ localGit.env.error }}</div>
        <div class="gm-flex-wrap gm-flex gm-mt-12">
          <el-button @click="router.push('/local-repos')"><el-icon><Connection /></el-icon><span>{{ t('nav.localRepos') }}</span></el-button>
          <el-button @click="router.push('/accounts')"><el-icon><Key /></el-icon><span>{{ t('nav.accounts') }}</span></el-button>
        </div>
      </div>
      <SettingsSshPanel />
    </template>

    <!-- 安全 -->
    <template v-else-if="activeTab === 'security'">
      <SettingsSecurityPanel />
    </template>

    <!-- 数据 -->
    <template v-else-if="activeTab === 'data'">
      <SettingsDataPanel />
    </template>

    <!-- 日志 -->
    <template v-else-if="activeTab === 'logs'">
      <div class="gm-card">
        <div class="gm-card-title">{{ t('ui.logsSection') }}</div>
        <p class="gm-small gm-muted" style="margin-top: 0">{{ t('logs.refreshHint') }} {{ t('logs.retention', { count: settings.logRetentionMax }) }}</p>
        <div class="gm-flex-between" style="margin-bottom: 12px">
          <div class="gm-grow">
            <div style="font-weight: 500">{{ t('ui.diagnosticsIncludeReposSetting') }}</div>
            <div class="gm-small gm-muted">{{ t('ui.includeRepoSettingHint') }}</div>
          </div>
          <el-switch v-model="includeRepoNamesModel" />
        </div>
        <div class="gm-flex-wrap gm-flex">
          <el-button type="primary" @click="router.push('/logs')"><el-icon><Document /></el-icon><span>{{ t('nav.logs') }}</span></el-button>
          <el-button @click="router.push('/help')"><el-icon><QuestionFilled /></el-icon><span>{{ t('nav.help') }}</span></el-button>
        </div>
        <div class="gm-small gm-tertiary gm-mt-12">{{ t('ui.logsRetentionHint') }} {{ t('logs.retention', { count: settings.logRetentionMax }) }}</div>
      </div>
    </template>

    <!-- 关于 -->
    <template v-else-if="activeTab === 'about'">
      <div class="gm-card">
        <div class="gm-flex" style="align-items: center; gap: 12px; margin-bottom: 12px">
          <img class="gm-brand-logo" :src="brandLogo" alt="GiteeMate" draggable="false" style="width: 44px; height: 44px" />
          <div>
            <div style="font-size: 18px; font-weight: 650">GiteeMate</div>
            <div class="gm-small gm-muted">{{ t('common.tagline') }}</div>
          </div>
        </div>
        <dl class="gm-meta-grid">
          <div><dt>{{ t('ui.aboutVersion') }}</dt><dd>{{ appVersion }}</dd></div>
          <div><dt>{{ t('ui.aboutLicense') }}</dt><dd>MIT</dd></div>
          <div><dt>{{ t('ui.aboutTech') }}</dt><dd>Vue 3 · TypeScript · Vite · Pinia · Element Plus · Dexie · Electron</dd></div>
          <div><dt>{{ t('ui.aboutDataLocation') }}</dt><dd>{{ t('ui.aboutDataLocationDesc') }}</dd></div>
        </dl>
        <div class="gm-divider" />
        <div style="font-weight: 600; margin-bottom: 6px">{{ t('ui.aboutDisclaimer') }}</div>
        <p class="gm-small gm-muted" style="margin: 0 0 10px">{{ t('ui.aboutDisclaimerText') }}</p>
        <div class="gm-divider" />
        <div style="font-weight: 600; margin-bottom: 6px">{{ t('ui.softwareDisclaimerTitle') }}</div>
        <div class="gm-software-disclaimer">
          <p class="gm-small gm-muted">{{ t('ui.softwareDisclaimerP1') }}</p>
          <p class="gm-small gm-muted">{{ t('ui.softwareDisclaimerP2') }}</p>
          <p class="gm-small gm-muted">{{ t('ui.softwareDisclaimerP3') }}</p>
          <p class="gm-small gm-muted">{{ t('ui.softwareDisclaimerP4') }}</p>
        </div>
        <div class="gm-flex-wrap gm-flex">
          <el-button @click="router.push('/help')"><el-icon><QuestionFilled /></el-icon><span>{{ t('nav.help') }}</span></el-button>
          <el-button @click="router.push('/logs')"><el-icon><Document /></el-icon><span>{{ t('nav.logs') }}</span></el-button>
          <el-button @click="router.push('/local-repos')"><el-icon><Connection /></el-icon><span>{{ t('nav.localRepos') }}</span></el-button>
        </div>
        <div class="gm-small gm-tertiary gm-mt-12">{{ t('help.versionInfo', { version: appVersion }) }}</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
}
.gm-software-disclaimer p {
  margin: 0 0 8px;
  line-height: 1.8;
  text-align: justify;
}
.gm-software-disclaimer p:last-child {
  margin-bottom: 0;
}
</style>
