<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Bell, Refresh, Setting, Check, Message, Share, Tickets, Box, Promotion, ChatDotRound } from '@element-plus/icons-vue'
import type { NotificationItem } from '@/shared/types'
import { formatDateTime, formatRelative } from '@/shared/format'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useNotificationStore } from '@/stores/notification'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { notificationPermission } from '@/platform/notify'
import { usePersistentState } from '@/composables/usePersistentState'
import StateBlock from '@/components/common/StateBlock.vue'
import LoadMore from '@/components/common/LoadMore.vue'

const { t } = useI18n()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const notifications = useNotificationStore()
const ui = useUiStore()
const logStore = useLogStore()

const items = computed(() => notifications.filteredItems)
const pollSeconds = computed(() => notifications.getPollSeconds())
const rateLimitRemaining = computed(() => accountStore.currentAccount?.rateLimitRemaining)
const pollingState = computed(() => {
  if (notifications.pollingPausedUntil > Date.now()) {
    return { label: t('notify.pollingPausedLabel'), cls: 'warning' }
  }
  if (pollSeconds.value <= 0) return { label: t('notify.pollingOff'), cls: 'info' }
  return { label: t('notify.pollingStatus', { seconds: pollSeconds.value }), cls: 'success' }
})
usePersistentState(
  () => `${accountStore.currentAccountId || 'guest'}:notify-filter`,
  notifications.filter,
  () => ({ status: 'all' as const, type: 'all' as const }),
)

const typeOptions: Array<{ value: 'all' | NotificationItem['type']; labelKey: string }> = [
  { value: 'all', labelKey: 'notify.typeAll' },
  { value: 'issue', labelKey: 'notify.typeIssue' },
  { value: 'pull_request', labelKey: 'notify.typePullRequest' },
  { value: 'comment', labelKey: 'notify.typeComment' },
  { value: 'mention', labelKey: 'notify.typeMention' },
  { value: 'release', labelKey: 'notify.typeRelease' },
  { value: 'other', labelKey: 'notify.typeOther' },
]

const typeIcon: Record<NotificationItem['type'], any> = {
  issue: Tickets,
  pull_request: Share,
  comment: ChatDotRound,
  mention: Promotion,
  release: Box,
  other: Message,
}
const typeColor: Record<NotificationItem['type'], string> = {
  issue: 'var(--gm-info)',
  pull_request: 'var(--gm-success)',
  comment: 'var(--gm-text-secondary)',
  mention: 'var(--gm-warning)',
  release: 'var(--gm-primary)',
  other: 'var(--gm-text-secondary)',
}

const emptyText = computed(() => {
  if (notifications.filter.status === 'unread') return t('notify.emptyUnread')
  if (notifications.filter.status !== 'all' || notifications.filter.type !== 'all') return t('notify.emptyFiltered')
  return t('notify.empty')
})

function refresh() {
  void notifications.refresh(false)
}

async function markAllRead() {
  if (!notifications.unreadCount) return
  try {
    await ElMessageBox.confirm(t('notify.markAllConfirm'), t('common.confirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  await notifications.markAllRead()
}

function openItem(item: NotificationItem) {
  void notifications.openNotification(item)
}

function typeLabel(type: NotificationItem['type']): string {
  return t(`notify.type${type === 'pull_request' ? 'PullRequest' : type.charAt(0).toUpperCase() + type.slice(1)}`)
}

/* 通知设置 */
const settingsDialog = ref(false)
const prefForm = reactive({
  desktopEnabled: true,
  dnd: false,
  pollSeconds: 120,
  events: { issue: true, pull_request: true, comment: true, mention: true, release: true, other: true },
  accountOverrides: {} as Record<string, boolean>,
})

function openSettings() {
  const prefs = settingsStore.settings.notificationPrefs
  prefForm.desktopEnabled = prefs.desktopEnabled
  prefForm.dnd = prefs.dnd
  prefForm.pollSeconds = prefs.pollSeconds
  prefForm.events = { ...prefs.events }
  prefForm.accountOverrides = { ...prefs.accountOverrides }
  notifications.notificationsPermission = notificationPermission()
  settingsDialog.value = true
}

async function saveSettings() {
  const poll = Math.max(0, Math.min(3600, Number(prefForm.pollSeconds) || 0))
  prefForm.pollSeconds = poll
  if (prefForm.desktopEnabled && !(typeof window !== 'undefined' && window.giteeMateDesktop)) {
    const granted = await notifications.ensurePermission()
    if (!granted) {
      prefForm.desktopEnabled = false
    }
  }
  settingsStore.update({
    notificationPrefs: {
      desktopEnabled: prefForm.desktopEnabled,
      dnd: prefForm.dnd,
      pollSeconds: poll,
      events: { ...prefForm.events },
      accountOverrides: { ...prefForm.accountOverrides },
    },
  })
  ui.success(t('notify.settingsSaved'))
  settingsDialog.value = false
}

async function requestPermission() {
  const ok = await notifications.ensurePermission()
  if (ok) ui.success(t('notify.settingsSaved'))
}

async function testNotification() {
  if (prefForm.desktopEnabled) {
    const { showDesktopNotification } = await import('@/platform/notify')
    await showDesktopNotification({ title: `${t('common.appName')} · ${t('notify.title')}`, body: t('notify.settingsDesc') })
    ui.info(t('notify.loaded'))
  }
}

watch(
  () => accountStore.currentAccountId,
  (id) => {
    if (id) void notifications.refresh(true, { skipNotify: true })
  },
)

onMounted(() => {
  void notifications.init()
  if (accountStore.currentAccountId && !notifications.loadedAt) {
    void notifications.refresh(true, { skipNotify: false })
  }
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('notify.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('notify.subtitle') }}</p>
      </div>
      <div class="gm-page-actions">
        <el-button :loading="notifications.loading" @click="refresh"><el-icon><Refresh /></el-icon><span>{{ t('notify.refresh') }}</span></el-button>
        <el-button type="primary" plain :disabled="!notifications.unreadCount" @click="markAllRead"><el-icon><Check /></el-icon><span>{{ t('notify.markAll') }}</span></el-button>
        <el-button @click="openSettings"><el-icon><Setting /></el-icon><span>{{ t('notify.settings') }}</span></el-button>
      </div>
    </div>

    <div v-if="!accountStore.currentAccount" class="gm-card">
      <div class="gm-empty">
        <el-icon class="gm-empty-icon"><Bell /></el-icon>
        <p>{{ t('notify.noAccount') }}</p>
        <el-button type="primary" @click="router.push('/accounts')">{{ t('account.addAccount') }}</el-button>
      </div>
    </div>

    <template v-else>
      <div class="gm-card">
        <div class="gm-card-title" style="margin-bottom: 6px">
          <span>{{ t('notify.centerTitle') }}</span>
          <span class="gm-chip" :class="pollingState.cls">{{ pollingState.label }}</span>
        </div>
        <div class="gm-flex-wrap gm-flex gm-small gm-muted" style="gap: 4px 14px">
          <span>{{ rateLimitRemaining !== undefined ? t('notify.rateLimitRemaining', { remaining: rateLimitRemaining }) : t('notify.rateLimitUnknown') }}</span>
          <span v-if="notifications.loadedAt">{{ t('notify.lastRefresh', { time: formatDateTime(notifications.loadedAt, settingsStore.locale) }) }}</span>
          <span v-if="notifications.pollingPausedUntil > Date.now()">{{ t('notify.rateLimited') }}</span>
        </div>
      </div>

      <div class="gm-card">
        <div class="gm-toolbar">
          <div class="gm-segmented" role="group" :aria-label="t('notify.title')">
            <button :class="{ active: notifications.filter.status === 'all' }" @click="notifications.filter.status = 'all'">{{ t('notify.all') }}（{{ notifications.items.length }}）</button>
            <button :class="{ active: notifications.filter.status === 'unread' }" @click="notifications.filter.status = 'unread'">{{ t('notify.unread') }}（{{ notifications.unreadCount }}）</button>
            <button :class="{ active: notifications.filter.status === 'read' }" @click="notifications.filter.status = 'read'">{{ t('notify.read') }}</button>
          </div>
          <el-select v-model="notifications.filter.type" style="width: 160px">
            <el-option v-for="opt in typeOptions" :key="opt.value" :label="t(opt.labelKey)" :value="opt.value" />
          </el-select>
          <span class="gm-toolbar-spacer" />
          <span class="gm-small gm-tertiary">{{ pollSeconds > 0 ? t('notify.pollInfo', { seconds: pollSeconds }) : t('notify.realtimeUnsupported') }}</span>
        </div>
      </div>

      <div v-if="notifications.lastError" class="gm-alert-banner danger" role="alert">
        <el-icon><Warning /></el-icon>
        <span class="gm-grow">{{ notifications.pollingPausedUntil > Date.now() ? t('notify.rateLimited') : `${t('notify.loadFailed')}：${notifications.lastError}` }}</span>
        <el-button size="small" @click="refresh">{{ t('common.retry') }}</el-button>
      </div>
      <div v-if="notifications.loadedAt" class="gm-small gm-tertiary">
        {{ t('notify.loaded') }} · {{ formatDateTime(notifications.loadedAt, settingsStore.locale) }}
        <span v-if="settingsStore.settings.notificationPrefs.pollSeconds > 0"> · {{ t('notify.clickToRead') }}</span>
      </div>

      <StateBlock :loading="notifications.loading && !notifications.items.length" :empty="!notifications.loading && !items.length" :empty-text="emptyText" @retry="refresh">
        <template #empty>
          <el-button size="small" @click="refresh">{{ t('common.refresh') }}</el-button>
        </template>
        <div class="gm-list">
          <div
            v-for="item in items"
            :key="item.id"
            class="gm-list-row clickable"
            :style="item.unread ? 'border-left: 3px solid var(--gm-primary)' : ''"
            role="button"
            tabindex="0"
            :aria-label="item.title"
            @click="openItem(item)"
            @keydown.enter="openItem(item)"
          >
            <el-icon :size="20" :style="{ color: typeColor[item.type], marginTop: '2px' }"><component :is="typeIcon[item.type]" /></el-icon>
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 4px 8px">
                <span v-if="item.unread" class="gm-dot" :aria-label="t('notify.unread')" />
                <span style="font-weight: 600; word-break: break-word">{{ item.title }}</span>
                <span class="gm-chip" :class="item.type === 'pull_request' ? 'success' : item.type === 'issue' ? 'info' : ''">{{ typeLabel(item.type) }}</span>
                <span v-if="item.unread" class="gm-chip primary">{{ t('notify.unread') }}</span>
              </div>
              <div v-if="item.content" class="gm-small gm-muted gm-clamp-2 gm-mt-8" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ item.content }}</div>
              <div class="gm-detail-meta gm-mt-8">
                <span v-if="item.repoFullName" :class="{ 'gm-private': settingsStore.settings.privacyMode }"><el-icon><FolderOpened /></el-icon>{{ item.repoFullName }}</span>
                <span v-if="item.actor"><img v-if="item.actor.avatarUrl" :src="item.actor.avatarUrl" class="gm-avatar" style="width: 18px; height: 18px" alt="" referrerpolicy="no-referrer" />{{ item.actor.login }}</span>
                <span :title="formatDateTime(item.updatedAt || item.createdAt, settingsStore.locale)">{{ formatRelative(item.updatedAt || item.createdAt, settingsStore.locale) }}</span>
              </div>
            </div>
            <el-button v-if="item.unread" size="small" text :aria-label="t('notify.markRead')" @click.stop="notifications.markRead(item)">
              <el-icon><Check /></el-icon><span>{{ t('notify.markRead') }}</span>
            </el-button>
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mt-8" style="text-align: center">{{ t('notify.realtimeUnsupported') }}</div>
      </StateBlock>
    </template>

    <!-- 通知设置 -->
    <el-dialog v-model="settingsDialog" :title="t('notify.settingsTitle')" width="560px">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('notify.settingsDesc') }}</p>
      <el-form label-position="top">
        <div class="gm-flex-between" style="margin-bottom: 10px">
          <div class="gm-grow">
            <div style="font-weight: 500">{{ t('notify.desktopNotify') }}</div>
            <div class="gm-small gm-muted">{{ t('notify.desktopNotifyHint') }}</div>
          </div>
          <el-switch v-model="prefForm.desktopEnabled" />
        </div>
        <div class="gm-flex-between" style="margin-bottom: 10px">
          <div class="gm-grow">
            <div style="font-weight: 500">{{ t('notify.dnd') }}</div>
            <div class="gm-small gm-muted">{{ t('notify.dndHint') }}</div>
          </div>
          <el-switch v-model="prefForm.dnd" />
        </div>
        <el-form-item :label="t('notify.pollInterval')">
          <el-input-number v-model="prefForm.pollSeconds" :min="0" :max="3600" :step="30" />
          <span class="gm-small gm-tertiary" style="margin-left: 10px">{{ t('notify.pollIntervalHint') }}</span>
        </el-form-item>
        <el-form-item :label="t('notify.eventTypes')">
          <div class="gm-flex-wrap gm-flex" style="gap: 4px 14px">
            <el-checkbox v-model="prefForm.events.issue">{{ t('notify.eventIssue') }}</el-checkbox>
            <el-checkbox v-model="prefForm.events.pull_request">{{ t('notify.eventPull') }}</el-checkbox>
            <el-checkbox v-model="prefForm.events.comment">{{ t('notify.eventComment') }}</el-checkbox>
            <el-checkbox v-model="prefForm.events.mention">{{ t('notify.eventMention') }}</el-checkbox>
            <el-checkbox v-model="prefForm.events.release">{{ t('notify.eventRelease') }}</el-checkbox>
            <el-checkbox v-model="prefForm.events.other">{{ t('notify.eventOther') }}</el-checkbox>
          </div>
        </el-form-item>
      </el-form>
      <div v-if="accountStore.accounts.length" class="gm-mt-8">
        <div class="gm-small gm-muted gm-mb-8">{{ t('notify.perAccount') }}</div>
        <div v-for="acc in accountStore.accounts" :key="acc.id" class="gm-flex-between" style="margin-bottom: 6px">
          <span class="gm-small">{{ acc.note || acc.login }}</span>
          <el-switch v-model="prefForm.accountOverrides[acc.id]" :active-value="true" :inactive-value="false" />
        </div>
      </div>
      <div class="gm-small gm-tertiary gm-mt-12">{{ t('notify.desktopOnlyNotify') }} · {{ t('notify.realtimeUnsupported') }}</div>
      <div class="gm-flex-wrap gm-flex gm-mt-8">
        <el-button size="small" @click="requestPermission">{{ t('notify.webNotifyPermission') }}</el-button>
        <el-button size="small" @click="testNotification">{{ t('common.preview') }}</el-button>
      </div>
      <template #footer>
        <el-button @click="settingsDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="saveSettings">{{ t('common.save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
