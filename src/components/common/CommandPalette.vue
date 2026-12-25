<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  Bell,
  Box,
  Connection,
  Document,
  FolderOpened,
  Lock,
  Moon,
  Odometer,
  QuestionFilled,
  Search,
  Setting,
  Share,
  Star,
  Sunny,
  Tickets,
  User,
} from '@element-plus/icons-vue'
import type { Component } from 'vue'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useNotificationStore } from '@/stores/notification'

type CommandGroup = 'page' | 'action' | 'repo'

interface CommandItem {
  id: string
  group: CommandGroup
  label: string
  sub?: string
  icon: Component
  keywords?: string
  run: () => void
}

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()

const router = useRouter()
const { t } = useI18n()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const notifications = useNotificationStore()

const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)

const isDark = computed(() => settingsStore.effectiveTheme === 'dark')

function close() {
  emit('update:modelValue', false)
}

function navigate(path: string) {
  close()
  void router.push(path)
}

const commands = computed<CommandItem[]>(() => {
  const accountId = accountStore.currentAccountId
  const recentAndFav: CommandItem[] = []
  const seen = new Set<string>()
  if (accountId) {
    for (const fav of library.favoritesFor(accountId)) {
      if (seen.has(fav.repoFullName)) continue
      seen.add(fav.repoFullName)
      recentAndFav.push({
        id: `repo-fav:${fav.repoFullName}`,
        group: 'repo',
        label: fav.repoFullName,
        sub: t('repo.favorite'),
        icon: Star,
        keywords: 'repo favorite',
        run: () => navigate(`/repos/${fav.repoFullName}`),
      })
    }
    for (const recent of library.recentFor(accountId)) {
      if (seen.has(recent.repoFullName)) continue
      seen.add(recent.repoFullName)
      recentAndFav.push({
        id: `repo-recent:${recent.repoFullName}`,
        group: 'repo',
        label: recent.repoFullName,
        sub: t('common.lastUpdated'),
        icon: FolderOpened,
        keywords: 'repo recent',
        run: () => navigate(`/repos/${recent.repoFullName}`),
      })
      if (recentAndFav.length >= 18) break
    }
  }

  return [
    { id: 'nav:dashboard', group: 'page', label: t('nav.dashboard'), icon: Odometer, run: () => navigate('/') },
    { id: 'nav:repos', group: 'page', label: t('nav.repos'), icon: FolderOpened, run: () => navigate('/repos') },
    { id: 'nav:search', group: 'page', label: t('nav.search'), icon: Search, run: () => navigate('/search') },
    { id: 'nav:favorites', group: 'page', label: t('nav.favorites'), icon: Star, run: () => navigate('/favorites') },
    { id: 'nav:issues', group: 'page', label: t('nav.issues'), icon: Tickets, run: () => navigate('/issues') },
    { id: 'nav:pulls', group: 'page', label: t('nav.pulls'), icon: Share, run: () => navigate('/pulls') },
    { id: 'nav:releases', group: 'page', label: t('nav.releases'), icon: Box, run: () => navigate('/releases') },
    { id: 'nav:notifications', group: 'page', label: t('nav.notifications'), icon: Bell, run: () => navigate('/notifications') },
    { id: 'nav:local', group: 'page', label: t('nav.localRepos'), icon: Connection, run: () => navigate('/local-repos') },
    { id: 'nav:accounts', group: 'page', label: t('nav.accounts'), icon: User, run: () => navigate('/accounts') },
    { id: 'nav:settings', group: 'page', label: t('nav.settings'), icon: Setting, run: () => navigate('/settings') },
    { id: 'nav:logs', group: 'page', label: t('nav.logs'), icon: Document, run: () => navigate('/logs') },
    { id: 'nav:help', group: 'page', label: t('nav.help'), icon: QuestionFilled, run: () => navigate('/help') },
    {
      id: 'action:theme',
      group: 'action',
      label: `${t('nav.theme')}（${isDark.value ? t('ui.themeLight') : t('ui.themeDark')}）`,
      icon: isDark.value ? Sunny : Moon,
      keywords: 'theme dark light 主题 深色 浅色',
      run: () => {
        settingsStore.setTheme(isDark.value ? 'light' : 'dark')
        close()
      },
    },
    {
      id: 'action:refresh-notify',
      group: 'action',
      label: t('notify.refresh'),
      icon: Bell,
      keywords: 'notify refresh 通知 刷新',
      run: () => {
        void notifications.refresh(true, { skipNotify: true })
        close()
      },
    },
    ...(settingsStore.lockEnabled
      ? [
          {
            id: 'action:lock',
            group: 'action' as const,
            label: t('nav.lock'),
            icon: Lock,
            keywords: 'lock 锁定',
            run: () => {
              settingsStore.lock()
              close()
            },
          },
        ]
      : []),
    ...recentAndFav,
  ]
})

const filtered = computed<CommandItem[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return commands.value
  return commands.value.filter((item) =>
    `${item.label} ${item.sub ?? ''} ${item.keywords ?? ''} ${item.group}`.toLowerCase().includes(q),
  )
})

const grouped = computed(() => {
  const result: Array<{ key: CommandGroup; label: string; items: CommandItem[] }> = []
  const labels: Record<CommandGroup, string> = {
    page: t('common.commandNavigate'),
    action: t('common.commandActions'),
    repo: t('common.commandRepos'),
  }
  for (const key of ['page', 'action', 'repo'] as CommandGroup[]) {
    const items = filtered.value.filter((item) => item.group === key)
    if (items.length) result.push({ key, label: labels[key], items })
  }
  return result
})

const flatFiltered = computed(() => grouped.value.flatMap((group) => group.items))

function runItem(item?: CommandItem) {
  if (!item) return
  item.run()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (flatFiltered.value.length) activeIndex.value = (activeIndex.value + 1) % flatFiltered.value.length
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (flatFiltered.value.length) activeIndex.value = (activeIndex.value - 1 + flatFiltered.value.length) % flatFiltered.value.length
  } else if (event.key === 'Enter') {
    event.preventDefault()
    runItem(flatFiltered.value[activeIndex.value])
  } else if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

function indexOfItem(item: CommandItem): number {
  return flatFiltered.value.findIndex((entry) => entry.id === item.id)
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    query.value = ''
    activeIndex.value = 0
    void nextTick(() => inputRef.value?.focus())
  },
)

watch(query, () => {
  activeIndex.value = 0
})
</script>

<template>
  <Teleport to="body">
    <div v-if="modelValue" class="gm-command-overlay" role="presentation" @mousedown.self="close">
      <div class="gm-command-panel" role="dialog" aria-modal="true" :aria-label="t('common.commandPalette')">
        <div class="gm-command-input-row">
          <el-icon><Search /></el-icon>
          <input
            ref="inputRef"
            v-model="query"
            class="gm-command-input"
            type="text"
            :placeholder="t('common.commandPalettePlaceholder')"
            :aria-label="t('common.commandPalettePlaceholder')"
            autocomplete="off"
            spellcheck="false"
            @keydown="onKeydown"
          />
          <kbd class="gm-command-kbd">Esc</kbd>
        </div>
        <div class="gm-command-list" role="listbox">
          <div v-if="!flatFiltered.length" class="gm-command-empty">{{ t('common.commandEmpty') }}</div>
          <template v-for="group in grouped" :key="group.key">
            <div class="gm-command-group">{{ group.label }}</div>
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              class="gm-command-item"
              :class="{ active: indexOfItem(item) === activeIndex }"
              role="option"
              :aria-selected="indexOfItem(item) === activeIndex"
              @mousedown.prevent="runItem(item)"
              @mouseenter="activeIndex = indexOfItem(item)"
            >
              <el-icon><component :is="item.icon" /></el-icon>
              <span class="gm-command-label gm-ellipsis">{{ item.label }}</span>
              <span v-if="item.sub" class="gm-command-sub gm-ellipsis">{{ item.sub }}</span>
            </button>
          </template>
        </div>
        <div class="gm-command-footer">
          <span>↑↓ {{ t('common.commandSelect') }}</span>
          <span>↵ {{ t('common.commandRun') }}</span>
          <span>Esc {{ t('common.close') }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.gm-command-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: calc(10vh + env(safe-area-inset-top, 0px)) 12px 24px;
}
.gm-command-panel {
  width: min(600px, 100%);
  max-height: min(70vh, 620px);
  display: flex;
  flex-direction: column;
  background: var(--gm-surface);
  border: 1px solid var(--gm-border);
  border-radius: 12px;
  box-shadow: var(--gm-shadow-lg);
  overflow: hidden;
}
.gm-command-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--gm-border);
  color: var(--gm-text-secondary);
  flex: none;
}
.gm-command-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--gm-text);
  font-size: 15px;
  padding: 4px 0;
}
.gm-command-kbd {
  font-size: 11px;
  border: 1px solid var(--gm-border);
  border-radius: 4px;
  padding: 1px 5px;
  color: var(--gm-text-tertiary);
  background: var(--gm-surface-2);
}
.gm-command-list {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
  min-height: 0;
}
.gm-command-group {
  padding: 8px 8px 4px;
  font-size: 11px;
  color: var(--gm-text-tertiary);
  font-weight: 600;
}
.gm-command-item {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--gm-text);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 7px;
  cursor: pointer;
  text-align: left;
  font-size: 13.5px;
}
.gm-command-item.active,
.gm-command-item:hover {
  background: var(--gm-primary-soft);
  color: var(--gm-primary);
}
.gm-command-label {
  flex: 1;
  min-width: 0;
}
.gm-command-sub {
  font-size: 11px;
  color: var(--gm-text-tertiary);
  max-width: 40%;
  flex-shrink: 0;
}
.gm-command-empty {
  padding: 24px 12px;
  text-align: center;
  color: var(--gm-text-secondary);
  font-size: 13px;
}
.gm-command-footer {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  padding: 7px 12px;
  border-top: 1px solid var(--gm-border);
  font-size: 11px;
  color: var(--gm-text-tertiary);
  flex: none;
}
@media (max-width: 640px) {
  .gm-command-overlay {
    padding: calc(16px + env(safe-area-inset-top, 0px)) 10px calc(16px + env(safe-area-inset-bottom, 0px));
  }
  .gm-command-panel {
    max-height: calc(100dvh - 32px);
  }
  .gm-command-sub {
    display: none;
  }
}
</style>
