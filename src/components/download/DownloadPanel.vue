<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DownloadTask } from '@/shared/types'
import { formatBytes, formatEta } from '@/shared/format'
import { useDownloadStore } from '@/stores/download'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { isAndroid as isAndroidPlatform } from '@/platform/types'
import { getDefaultDownloadDir } from '@/platform/downloader'

defineEmits<{ (e: 'close'): void }>()

const { t } = useI18n()
const store = useDownloadStore()
const settings = useSettingsStore()
const ui = useUiStore()

const tasks = computed(() => store.sortedTasks)
const filter = ref<'all' | 'active' | 'success' | 'failed'>('all')
const downloadDir = ref('')

const visibleTasks = computed(() => {
  if (filter.value === 'all') return tasks.value
  if (filter.value === 'active') return tasks.value.filter((task) => ['queued', 'downloading', 'paused'].includes(task.status))
  if (filter.value === 'success') return tasks.value.filter((task) => task.status === 'success')
  return tasks.value.filter((task) => ['failed', 'canceled'].includes(task.status))
})

const summary = computed(() => {
  let success = 0
  let bytes = 0
  for (const task of tasks.value) {
    if (task.status === 'success') success++
    bytes += task.status === 'success' ? task.totalBytes ?? task.downloadedBytes : task.downloadedBytes
  }
  return { total: tasks.value.length, success, bytes }
})

const filterOptions = computed(() => [
  { value: 'all' as const, label: t('download.filterAll') },
  { value: 'active' as const, label: t('download.filterActive') },
  { value: 'success' as const, label: t('download.filterSuccess') },
  { value: 'failed' as const, label: t('download.filterFailed') },
])

onMounted(async () => {
  try {
    if (isDesktop()) {
      downloadDir.value = (settings.settings.downloadDir || (await getDefaultDownloadDir())).replace(/[\\/]+$/, '')
    } else if (isAndroidPlatform()) {
      downloadDir.value = window.giteeMateAndroid?.getDownloadDir?.() || ''
    }
  } catch {
    downloadDir.value = ''
  }
})

const statusType: Record<DownloadTask['status'], 'primary' | 'success' | 'warning' | 'danger' | 'info'> = {
  queued: 'info',
  downloading: 'primary',
  paused: 'warning',
  success: 'success',
  failed: 'danger',
  canceled: 'info',
}

function percent(task: DownloadTask): number {
  if (task.status === 'success') return 100
  if (task.totalBytes && task.totalBytes > 0) {
    return Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
  }
  return 0
}

function progressText(task: DownloadTask): string {
  const total = task.totalBytes ? formatBytes(task.totalBytes) : t('download.unknownSize')
  return `${formatBytes(task.downloadedBytes)} / ${total}`
}

function statusLabel(task: DownloadTask): string {
  return t(`download.status${task.status.charAt(0).toUpperCase()}${task.status.slice(1)}`)
}

function sourceText(task: DownloadTask): string {
  if (task.repoFullName) return task.version ? `${task.repoFullName} · ${task.version}` : task.repoFullName
  const map: Record<string, string> = {
    'release-asset': t('download.sourceType.releaseAsset'),
    file: t('download.sourceType.file'),
    archive: t('download.sourceType.archive'),
    unknown: t('download.sourceType.unknown'),
  }
  return map[task.sourceType] ?? t('download.sourceType.unknown')
}

function canPause(task: DownloadTask): boolean {
  return task.status === 'downloading'
}

function canResume(task: DownloadTask): boolean {
  return task.status === 'paused'
}

function canRetry(task: DownloadTask): boolean {
  return task.status === 'failed' || task.status === 'canceled'
}

function canCancel(task: DownloadTask): boolean {
  return ['downloading', 'queued', 'paused'].includes(task.status)
}

function isDesktop(): boolean {
  return typeof window !== 'undefined' && !!window.giteeMateDesktop
}

async function handlePause(task: DownloadTask) {
  await store.pauseTask(task.id)
  if (!isDesktop()) ui.info(t('download.pauseUnsupportedWeb'))
}

async function handleResume(task: DownloadTask) {
  await store.resumeTask(task.id)
  if (!isDesktop() && task.status !== 'failed') ui.info(t('download.resumeRestartWeb'))
}

async function handleRetry(task: DownloadTask) {
  await store.retryTask(task.id)
}
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; height: 100%">
    <div class="gm-flex-between">
      <div>
        <div style="font-size: 16px; font-weight: 650">{{ t('download.title') }}</div>
        <div class="gm-small gm-muted">{{ store.activeCount ? t('download.activeCount', { count: store.activeCount }) : t('download.subtitle') }}</div>
      </div>
      <div class="gm-flex">
        <el-button v-if="tasks.length" size="small" @click="store.clearCompleted()">{{ t('download.clearCompleted') }}</el-button>
        <button class="gm-icon-btn" :aria-label="t('download.closePanel')" @click="$emit('close')">
          <el-icon><Close /></el-icon>
        </button>
      </div>
    </div>

    <div class="gm-flex-between" style="gap: 8px; align-items: center">
      <div class="gm-small gm-tertiary" style="line-height: 1.5; flex: 1; min-width: 0">
        {{ isDesktop() ? t('download.desktopSaveHint') : isAndroidPlatform() ? t('download.androidSaveHint') : t('download.browserSaveHint') }}
      </div>
      <el-button v-if="isDesktop() || isAndroidPlatform()" size="small" @click="store.openDownloadDir()">
        <el-icon><FolderOpened /></el-icon><span>{{ t('download.openDownloadDir') }}</span>
      </el-button>
    </div>

    <div v-if="tasks.length" class="gm-flex-col" style="gap: 8px">
      <div class="gm-flex-wrap gm-flex gm-small gm-muted" style="gap: 4px 12px">
        <span>{{ t('download.summaryTotal', { count: summary.total }) }}</span>
        <span>{{ t('download.summaryCompleted', { count: summary.success }) }}</span>
        <span>{{ t('download.summarySize', { size: formatBytes(summary.bytes) }) }}</span>
      </div>
      <div v-if="downloadDir" class="gm-small gm-tertiary gm-ellipsis" :title="downloadDir">{{ t('download.downloadDirPath', { path: downloadDir }) }}</div>
      <div class="gm-segmented" role="group" :aria-label="t('download.filterLabel')">
        <button v-for="opt in filterOptions" :key="opt.value" type="button" :class="{ active: filter === opt.value }" @click="filter = opt.value">{{ opt.label }}</button>
      </div>
    </div>

    <div v-if="!tasks.length" class="gm-empty" style="flex: 1; display: flex; flex-direction: column; justify-content: center">
      <el-icon class="gm-empty-icon"><Download /></el-icon>
      <p>{{ t('download.empty') }}</p>
    </div>

    <div v-else-if="!visibleTasks.length" class="gm-empty" style="flex: 1; display: flex; flex-direction: column; justify-content: center">
      <p>{{ t('download.filterEmpty') }}</p>
    </div>

    <div v-else class="gm-flex-col" style="gap: 10px; overflow-y: auto; flex: 1; padding-right: 2px">
      <div v-for="task in visibleTasks" :key="task.id" class="gm-card" style="padding: 12px; box-shadow: none">
        <div class="gm-flex-between" style="align-items: flex-start">
          <div class="gm-grow">
            <div class="gm-flex" style="align-items: flex-start; gap: 6px">
              <span style="font-weight: 600; word-break: break-all">{{ task.displayName || task.fileName }}</span>
              <span v-if="task.risky" class="gm-chip danger">{{ t('release.executableWarning') }}</span>
            </div>
            <div class="gm-small gm-muted gm-ellipsis" :title="sourceText(task)" style="margin-top: 2px">{{ sourceText(task) }}</div>
          </div>
          <span class="gm-chip" :class="statusType[task.status]">{{ statusLabel(task) }}</span>
        </div>

        <div class="gm-mt-8">
          <el-progress
            :percentage="percent(task)"
            :status="task.status === 'failed' ? 'exception' : task.status === 'success' ? 'success' : undefined"
            :stroke-width="6"
            :show-text="!!task.totalBytes || task.status === 'success'"
            :indeterminate="task.status === 'downloading' && !task.totalBytes"
          />
          <div class="gm-flex-wrap gm-flex gm-small gm-muted" style="margin-top: 6px; gap: 4px 12px">
            <span>{{ progressText(task) }}</span>
            <span v-if="task.status === 'downloading' && task.speed">{{ t('download.speed') }}：{{ formatBytes(task.speed) }}/s</span>
            <span v-if="task.status === 'downloading' && task.etaSeconds !== undefined">{{ t('download.eta') }}：{{ formatEta(task.etaSeconds) }}</span>
            <span v-if="task.status === 'downloading' && task.supportsRange" class="gm-chip success">{{ t('download.resumeHint') }}</span>
          </div>
        </div>

        <div class="gm-small gm-tertiary gm-break" style="margin-top: 6px">
          <div>{{ t('download.fileName') }}：{{ task.fileName }}</div>
          <div :title="task.targetPath">{{ t('download.targetPath') }}：{{ task.targetPath }}</div>
          <div v-if="task.status === 'success' && task.checksum">{{ t('download.checksum') }}：<span class="gm-mono">{{ task.checksum.slice(0, 16) }}…</span></div>
          <div v-if="task.status === 'success'" class="gm-flex-wrap gm-flex" style="gap: 0 8px">
            <el-button v-if="isDesktop() || isAndroidPlatform()" link size="small" @click="store.openFolder(task)">{{ t('download.openFolder') }}</el-button>
            <el-button v-if="isDesktop() || isAndroidPlatform()" link size="small" @click="store.openFile(task)">{{ t('download.openFile') }}</el-button>
            <el-button v-if="isAndroidPlatform()" link size="small" @click="store.shareTask(task)">{{ t('download.share') }}</el-button>
          </div>
          <div v-if="task.status === 'failed'" style="color: var(--gm-danger); margin-top: 4px">
            {{ t('download.error') }}：{{ task.errorMessage || task.errorCode }}
            <div v-if="task.errorCode === 'AUTH_INVALID'" class="gm-small gm-tertiary">{{ t('download.urlExpiredHint') }}</div>
          </div>
          <div v-if="task.status === 'paused'" class="gm-small gm-tertiary" style="margin-top: 4px">
            {{ isDesktop() ? t('download.resumeHint') : t('download.resumeRestartWeb') }}
          </div>
        </div>

        <div class="gm-flex-wrap gm-flex" style="margin-top: 8px; gap: 6px">
          <el-button v-if="canPause(task)" size="small" @click="handlePause(task)">
            <el-icon><VideoPause /></el-icon><span>{{ t('download.pause') }}</span>
          </el-button>
          <el-button v-if="canResume(task)" size="small" type="primary" @click="handleResume(task)">
            <el-icon><VideoPlay /></el-icon><span>{{ task.status === 'paused' ? t('download.resume') : t('download.retry') }}</span>
          </el-button>
          <el-button v-if="canRetry(task)" size="small" type="primary" @click="handleRetry(task)">
            <el-icon><RefreshRight /></el-icon><span>{{ t('download.retry') }}</span>
          </el-button>
          <el-button v-if="canCancel(task)" size="small" @click="store.cancelTask(task.id)">{{ t('download.cancelTask') }}</el-button>
          <el-button v-if="task.status !== 'downloading'" size="small" text @click="store.removeTask(task.id)">{{ t('download.removeTask') }}</el-button>
        </div>
      </div>
    </div>
  </div>
</template>
