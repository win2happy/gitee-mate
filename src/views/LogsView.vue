<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Download, Delete, CopyDocument, Document } from '@element-plus/icons-vue'
import type { LogEntry } from '@/shared/types'
import { formatDateTime, formatDuration } from '@/shared/format'
import { redactDeep, redactString } from '@/shared/redact'
import { collectDiagnostics } from '@/domain/diagnostics'
import { db } from '@/storage/db'
import { useLogStore } from '@/stores/log'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { saveTextFile } from '@/platform/files'
import StateBlock from '@/components/common/StateBlock.vue'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const logStore = useLogStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()

type LogTab = 'operation' | 'network' | 'git' | 'diagnostics'
const activeTab = ref<LogTab>('operation')
const tabs: Array<{ key: LogTab; labelKey: string }> = [
  { key: 'operation', labelKey: 'logs.tabsOperation' },
  { key: 'network', labelKey: 'logs.tabsNetwork' },
  { key: 'git', labelKey: 'logs.tabsGit' },
  { key: 'diagnostics', labelKey: 'logs.tabsDiagnostics' },
]

watch(
  () => route.query.tab,
  (tab) => {
    const value = String(tab ?? '')
    if (['operation', 'network', 'git', 'diagnostics'].includes(value)) activeTab.value = value as LogTab
    else if (value === 'help') void router.replace('/help')
  },
  { immediate: true },
)

const filter = reactive({ module: '', level: '', keyword: '' })
const entries = computed(() => logStore.entries)
const loading = computed(() => logStore.loading)
const autoRefresh = ref(false)
let autoTimer: ReturnType<typeof setInterval> | undefined

const moduleOptions = computed(() => {
  const set = new Set<string>(entries.value.map((e) => e.module).filter(Boolean))
  return Array.from(set).sort()
})

async function reload() {
  if (activeTab.value === 'diagnostics') return
  await logStore.loadLogs(activeTab.value, {
    type: activeTab.value,
    module: filter.module || undefined,
    level: filter.level || undefined,
    keyword: filter.keyword.trim() || undefined,
  })
}

watch(activeTab, (tab) => {
  filter.module = ''
  filter.level = ''
  filter.keyword = ''
  if (tab !== 'diagnostics') void reload()
})
watch(autoRefresh, (value) => {
  if (autoTimer) {
    clearInterval(autoTimer)
    autoTimer = undefined
  }
  if (value) {
    autoTimer = setInterval(() => {
      if (activeTab.value !== 'diagnostics') void logStore.loadLogs(activeTab.value, {
        type: activeTab.value,
        module: filter.module || undefined,
        level: filter.level || undefined,
        keyword: filter.keyword.trim() || undefined,
      })
    }, 5000)
  }
})

function levelTag(level: LogEntry['level']): 'info' | 'success' | 'warning' | 'danger' {
  if (level === 'error') return 'danger'
  if (level === 'warn') return 'warning'
  if (level === 'debug') return 'info'
  return 'success'
}

function resultLabel(result: LogEntry['result']): string {
  if (result === 'success') return t('logs.resultSuccess')
  if (result === 'failed') return t('logs.resultFailed')
  return t('logs.resultCanceled')
}

/* 详情 */
const detailVisible = ref(false)
const detailEntry = ref<LogEntry | null>(null)
function openDetail(entry: LogEntry) {
  detailEntry.value = entry
  detailVisible.value = true
}
async function copyEntry(entry: LogEntry) {
  const text = JSON.stringify(redactDeep(entry), null, 2)
  try {
    await navigator.clipboard.writeText(text)
    ui.success(t('logs.copied'))
  } catch {
    ui.error(t('common.copyFailed'))
  }
}

/* 导出 */
async function exportLogs(format: 'json' | 'text') {
  if (!entries.value.length) {
    ui.warn(t('logs.exportNoData'))
    return
  }
  const type = activeTab.value
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const safeEntries = redactDeep(entries.value) as LogEntry[]
  let content = ''
  let ext = 'json'
  if (format === 'json') {
    content = JSON.stringify({ exportedAt: new Date().toISOString(), type, count: safeEntries.length, entries: safeEntries }, null, 2)
  } else {
    ext = 'txt'
    content = safeEntries
      .map((e) => `[${e.timestamp}] [${e.level.toUpperCase()}] [${e.type}/${e.module}] ${e.action} · ${e.result}${e.errorCode ? ` · ${e.errorCode}` : ''}\n  ${e.message}${e.accountAlias ? `\n  account: ${e.accountAlias}` : ''}`)
      .join('\n')
  }
  try {
    const saved = await saveTextFile(`giteemate-logs-${type}-${stamp}.${ext}`, content, format === 'json' ? 'application/json' : 'text/plain')
    if (saved) {
      ui.success(t('logs.exportSuccess'))
      await logStore.logOperation({ module: 'logs', action: 'logs.export', result: 'success', message: `导出日志 ${type}（${safeEntries.length} 条，${format}）` })
    }
  } catch (error) {
    ui.error(`${t('logs.exportFailed')}：${error instanceof Error ? error.message : String(error)}`)
  }
}

async function confirmBox(message: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, t('common.confirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
    return true
  } catch {
    return false
  }
}

async function clearFiltered() {
  if (!entries.value.length) return
  if (!(await confirmBox(`${t('logs.clearFiltered')}（${entries.value.length}）`))) return
  const ids = entries.value.map((e) => e.id).filter((id): id is number => typeof id === 'number')
  if (ids.length) await db.logs.bulkDelete(ids)
  ui.success(t('logs.clearSuccess'))
  await reload()
}

async function clearOlder() {
  if (!(await confirmBox(t('logs.clearOlderConfirm')))) return
  await logStore.clear({ type: activeTab.value === 'diagnostics' ? undefined : activeTab.value, before: Date.now() - 7 * 24 * 3600 * 1000 })
  ui.success(t('logs.clearSuccess'))
}

async function clearAll() {
  if (!(await confirmBox(t('logs.clearAllConfirm')))) return
  await logStore.clear({ type: activeTab.value === 'diagnostics' ? undefined : activeTab.value })
  ui.success(t('logs.clearSuccess'))
}

/* 诊断 */
const diagOptions = reactive({
  includeRepos: settingsStore.settings.includeRepoNamesInDiagnostics,
  anonymize: true,
})
const diagLoading = ref(false)
const diagData = ref<Record<string, unknown> | null>(null)
const diagError = ref('')

async function collect() {
  diagLoading.value = true
  diagError.value = ''
  try {
    diagData.value = await collectDiagnostics({
      includeRepoNames: diagOptions.includeRepos,
      anonymize: diagOptions.anonymize,
    })
  } catch (error) {
    diagError.value = error instanceof Error ? error.message : String(error)
  } finally {
    diagLoading.value = false
  }
}

async function copyDiagnostics() {
  if (!diagData.value) return
  try {
    await navigator.clipboard.writeText(JSON.stringify(diagData.value, null, 2))
    ui.success(t('logs.diagnosticsCopied'))
  } catch {
    ui.error(t('common.copyFailed'))
  }
}

async function exportDiagnostics() {
  if (!diagData.value) return
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const saved = await saveTextFile(`giteemate-diagnostics-${stamp}.json`, JSON.stringify(diagData.value, null, 2))
    if (saved) ui.success(t('logs.diagnosticsExportSuccess'))
  } catch (error) {
    ui.error(`${t('logs.diagnosticsExportFailed')}：${error instanceof Error ? error.message : String(error)}`)
  }
}

const mailtoHref = computed(() => {
  const subject = encodeURIComponent(t('logs.diagnosticsMailSubject'))
  const body = encodeURIComponent(`${t('logs.diagnosticsMailBody')}\n\nGiteeMate ${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''}`)
  return `mailto:?subject=${subject}&body=${body}`
})

onMounted(() => {
  void reload()
})
onBeforeUnmount(() => {
  if (autoTimer) clearInterval(autoTimer)
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('logs.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('logs.subtitle') }}</p>
      </div>
      <div class="gm-page-actions">
        <el-button @click="router.push('/help')">{{ t('nav.help') }}</el-button>
      </div>
    </div>

    <div class="gm-card gm-card-flush">
      <div class="gm-tabs" style="padding: 0 8px">
        <button v-for="tab in tabs" :key="tab.key" class="gm-tab" :class="{ active: activeTab === tab.key }" @click="activeTab = tab.key">
          {{ t(tab.labelKey) }}
        </button>
      </div>
    </div>

    <!-- 日志 -->
    <template v-if="activeTab !== 'diagnostics'">
      <div class="gm-card">
        <div class="gm-filters">
          <div class="gm-filter-item">
            <label>{{ t('logs.filterModule') }}</label>
            <el-select v-model="filter.module" clearable :placeholder="t('logs.allModules')" @change="reload">
              <el-option :label="t('logs.allModules')" value="" />
              <el-option v-for="m in moduleOptions" :key="m" :label="m" :value="m" />
            </el-select>
          </div>
          <div class="gm-filter-item">
            <label>{{ t('logs.filterLevel') }}</label>
            <el-select v-model="filter.level" clearable :placeholder="t('logs.allLevels')" @change="reload">
              <el-option :label="t('logs.allLevels')" value="" />
              <el-option label="debug" value="debug" />
              <el-option label="info" value="info" />
              <el-option label="warn" value="warn" />
              <el-option label="error" value="error" />
            </el-select>
          </div>
          <div class="gm-filter-item wide">
            <label>{{ t('common.search') }}</label>
            <el-input v-model="filter.keyword" :placeholder="t('logs.searchPlaceholder')" clearable @keyup.enter="reload">
              <template #append><el-button @click="reload">{{ t('common.search') }}</el-button></template>
            </el-input>
          </div>
          <div class="gm-flex-wrap gm-flex" style="align-items: center">
            <el-button :loading="loading" @click="reload"><el-icon><Refresh /></el-icon></el-button>
            <el-checkbox v-model="autoRefresh">{{ t('logs.autoRefresh') }}</el-checkbox>
            <el-dropdown trigger="click" @command="exportLogs">
              <el-button><el-icon><Download /></el-icon><span>{{ t('logs.export') }}</span></el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="json">{{ t('logs.exportFormatJson') }}</el-dropdown-item>
                  <el-dropdown-item command="text">{{ t('logs.exportFormatText') }}</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <el-dropdown trigger="click">
              <el-button type="danger" plain><el-icon><Delete /></el-icon><span>{{ t('common.clear') }}</span></el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item @click="clearFiltered">{{ t('logs.clearFiltered') }}（{{ entries.length }}）</el-dropdown-item>
                  <el-dropdown-item @click="clearOlder">{{ t('logs.clearOlderThan') }}</el-dropdown-item>
                  <el-dropdown-item divided @click="clearAll">{{ t('logs.clearAll') }}</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mt-8">
          {{ t('logs.totalEntries', { count: entries.length }) }} · {{ t('logs.retention', { count: settingsStore.settings.logRetentionMax }) }} · {{ t('logs.refreshHint') }}
        </div>
      </div>

      <StateBlock :loading="loading && !entries.length" :empty="!loading && !entries.length" :empty-text="t('logs.empty')" @retry="reload">
        <div class="gm-table-wrap gm-card" style="padding: 0">
          <table class="gm-table gm-table-mobile-card">
            <thead>
              <tr>
                <th style="width: 150px">{{ t('logs.timestamp') }}</th>
                <th style="width: 76px">{{ t('logs.filterLevel') }}</th>
                <th style="width: 90px">{{ t('logs.module') }}</th>
                <th>{{ t('logs.action') }}</th>
                <th style="width: 84px">{{ t('logs.result') }}</th>
                <th style="width: 84px">{{ t('logs.duration') }}</th>
                <th style="width: 60px"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="entry in entries" :key="entry.id" style="cursor: pointer" @click="openDetail(entry)">
                <td data-label="Time" class="gm-small gm-mono">{{ formatDateTime(entry.timestamp, settingsStore.locale) }}</td>
                <td data-label="Level"><span class="gm-chip" :class="levelTag(entry.level)">{{ entry.level }}</span></td>
                <td data-label="Module"><span class="gm-small">{{ entry.module }}</span></td>
                <td data-label="Action">
                  <div style="font-weight: 500" class="gm-break">{{ entry.action }}</div>
                  <div class="gm-small gm-muted gm-break">{{ entry.message }}</div>
                </td>
                <td data-label="Result">
                  <span class="gm-chip" :class="entry.result === 'success' ? 'success' : entry.result === 'failed' ? 'danger' : 'warning'">{{ resultLabel(entry.result) }}</span>
                  <div v-if="entry.errorCode" class="gm-small gm-tertiary gm-mono">{{ entry.errorCode }}</div>
                </td>
                <td data-label="Duration" class="gm-small">{{ entry.durationMs !== undefined ? formatDuration(entry.durationMs) : '—' }}</td>
                <td data-label="Detail">
                  <el-button text size="small" :aria-label="t('logs.detail')" @click.stop="openDetail(entry)"><el-icon><Document /></el-icon></el-button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </StateBlock>
    </template>

    <!-- 诊断 -->
    <template v-else>
      <div class="gm-card">
        <div class="gm-card-title">{{ t('logs.diagnosticsTitle') }}</div>
        <p class="gm-small gm-muted" style="margin-top: 0">{{ t('logs.diagnosticsDesc') }}</p>
        <div class="gm-flex-col" style="gap: 8px; margin-bottom: 12px">
          <el-checkbox v-model="diagOptions.includeRepos">{{ t('logs.diagnosticsIncludeRepos') }}</el-checkbox>
          <div class="gm-small gm-tertiary">{{ t('logs.diagnosticsIncludeReposHint') }}</div>
          <el-checkbox v-model="diagOptions.anonymize">{{ t('logs.diagnosticsAnonymize') }}</el-checkbox>
          <div class="gm-small gm-tertiary">{{ t('logs.diagnosticsAnonymizeHint') }}</div>
        </div>
        <div class="gm-flex-wrap gm-flex">
          <el-button type="primary" :loading="diagLoading" @click="collect"><el-icon><Document /></el-icon><span>{{ diagLoading ? t('logs.collecting') : t('logs.collect') }}</span></el-button>
          <el-button :disabled="!diagData" @click="copyDiagnostics"><el-icon><CopyDocument /></el-icon><span>{{ t('logs.diagnosticsCopy') }}</span></el-button>
          <el-button :disabled="!diagData" @click="exportDiagnostics"><el-icon><Download /></el-icon><span>{{ t('logs.diagnosticsExport') }}</span></el-button>
          <el-button tag="a" :href="mailtoHref">{{ t('logs.diagnosticsMailto') }}</el-button>
        </div>
        <div class="gm-small gm-tertiary gm-mt-8">{{ t('logs.diagnosticsNoSend') }} · {{ t('logs.diagnosticsPrivacyNote') }}</div>
        <el-alert v-if="diagError" type="error" :title="diagError" :closable="false" show-icon class="gm-mt-8" />
      </div>

      <div v-if="diagData" class="gm-card">
        <div class="gm-card-title">{{ t('logs.diagnosticsPreview') }}</div>
        <pre class="gm-code-inline" style="display: block; padding: 12px; overflow: auto; max-height: 60vh; white-space: pre-wrap; word-break: break-word; font-size: 12px">{{ JSON.stringify(diagData, null, 2) }}</pre>
      </div>
    </template>

    <!-- 日志详情 -->
    <el-dialog v-model="detailVisible" :title="t('logs.detail')" width="700px">
      <template v-if="detailEntry">
        <dl class="gm-meta-grid">
          <div><dt>{{ t('logs.timestamp') }}</dt><dd class="gm-mono gm-small">{{ formatDateTime(detailEntry.timestamp, settingsStore.locale) }}</dd></div>
          <div><dt>{{ t('logs.filterType') }}</dt><dd>{{ detailEntry.type }}</dd></div>
          <div><dt>{{ t('logs.module') }}</dt><dd>{{ detailEntry.module }}</dd></div>
          <div><dt>{{ t('logs.filterLevel') }}</dt><dd><span class="gm-chip" :class="levelTag(detailEntry.level)">{{ detailEntry.level }}</span></dd></div>
          <div><dt>{{ t('logs.action') }}</dt><dd>{{ detailEntry.action }}</dd></div>
          <div><dt>{{ t('logs.result') }}</dt><dd>{{ resultLabel(detailEntry.result) }}</dd></div>
          <div><dt>{{ t('logs.duration') }}</dt><dd>{{ detailEntry.durationMs !== undefined ? formatDuration(detailEntry.durationMs) : '—' }}</dd></div>
          <div><dt>{{ t('logs.errorCode') }}</dt><dd class="gm-mono gm-small">{{ detailEntry.errorCode || '—' }}</dd></div>
          <div v-if="detailEntry.accountAlias"><dt>{{ t('logs.account') }}</dt><dd>{{ detailEntry.accountAlias }}</dd></div>
        </dl>
        <div class="gm-mt-12">
          <div class="gm-small gm-muted gm-mb-8">{{ t('logs.message') }}</div>
          <div class="gm-pre-wrap gm-break">{{ detailEntry.message }}</div>
        </div>
        <div v-if="detailEntry.context" class="gm-mt-12">
          <div class="gm-small gm-muted gm-mb-8">{{ t('logs.context') }}</div>
          <pre class="gm-code-inline" style="display: block; padding: 8px; overflow: auto; max-height: 220px; font-size: 12px">{{ JSON.stringify(detailEntry.context, null, 2) }}</pre>
        </div>
        <div v-if="detailEntry.meta" class="gm-mt-12">
          <div class="gm-small gm-muted gm-mb-8">{{ t('logs.meta') }}</div>
          <pre class="gm-code-inline" style="display: block; padding: 8px; overflow: auto; max-height: 220px; font-size: 12px">{{ JSON.stringify(detailEntry.meta, null, 2) }}</pre>
        </div>
        <div class="gm-flex gm-mt-12" style="justify-content: flex-end">
          <el-button @click="copyEntry(detailEntry)"><el-icon><CopyDocument /></el-icon><span>{{ t('logs.copyEntry') }}</span></el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>
