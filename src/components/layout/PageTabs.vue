<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Close } from '@element-plus/icons-vue'
import { useSettingsStore } from '@/stores/settings'
import { usePageTabsStore } from '@/stores/pageTabs'
import type { PageTab } from '@/stores/pageTabs'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const settingsStore = useSettingsStore()
const tabsStore = usePageTabsStore()
const barRef = ref<HTMLElement | null>(null)

const enabled = computed(() => settingsStore.settings.multiTab === true)
const tabs = computed(() => tabsStore.tabs)
const activeKey = computed(() => tabsStore.activeKey)

function decodeParam(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value
  if (typeof raw !== 'string') return ''
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function currentTab(): PageTab {
  const key = route.path || '/'
  if (route.name === 'repo-detail') {
    const owner = decodeParam(route.params.owner)
    const repo = decodeParam(route.params.repo)
    const title = owner && repo ? `${owner}/${repo}` : ''
    return { key, fullPath: route.fullPath, title: title || undefined, titleKey: title ? undefined : 'repo.detail' }
  }
  const titleKey = typeof route.meta.titleKey === 'string' ? route.meta.titleKey : undefined
  return { key, fullPath: route.fullPath, titleKey }
}

function tabLabel(tab: PageTab): string {
  return tab.title || (tab.titleKey ? t(tab.titleKey) : t('common.appName'))
}

function scrollActiveIntoView() {
  const bar = barRef.value
  const el = bar?.querySelector<HTMLElement>('.gm-page-tab.active')
  if (!bar || !el) return
  const barRect = bar.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  if (rect.left < barRect.left) bar.scrollTo({ left: Math.max(0, bar.scrollLeft - (barRect.left - rect.left) - 8), behavior: 'smooth' })
  else if (rect.right > barRect.right) bar.scrollTo({ left: bar.scrollLeft + (rect.right - barRect.right) + 8, behavior: 'smooth' })
}

watch(
  () => [enabled.value, route.fullPath] as const,
  ([on]) => {
    if (!on) {
      tabsStore.reset()
      return
    }
    tabsStore.open(currentTab())
    void nextTick(scrollActiveIntoView)
  },
  { immediate: true },
)

watch(activeKey, () => {
  void nextTick(scrollActiveIntoView)
})

function activate(tab: PageTab) {
  if (tab.key === activeKey.value) return
  const target = tabsStore.activate(tab.key)
  if (target) void router.push(target)
}

function close(tab: PageTab) {
  const target = tabsStore.close(tab.key)
  if (target) void router.push(target)
}
</script>

<template>
  <div v-if="enabled && tabs.length" ref="barRef" class="gm-page-tabs" role="tablist" :aria-label="t('common.tabsLabel')">
    <div v-for="tab in tabs" :key="tab.key" class="gm-page-tab" :class="{ active: tab.key === activeKey }" :title="tabLabel(tab)">
      <button type="button" class="gm-page-tab-main" role="tab" :aria-selected="tab.key === activeKey" @click="activate(tab)">
        <span class="gm-page-tab-title">{{ tabLabel(tab) }}</span>
      </button>
      <button v-if="tabs.length > 1" type="button" class="gm-page-tab-close" :aria-label="`${t('common.closeTab')} ${tabLabel(tab)}`" @click="close(tab)">
        <el-icon><Close /></el-icon>
      </button>
    </div>
  </div>
</template>

<style scoped>
.gm-page-tabs {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  gap: 4px;
  padding: 6px 16px 0;
  background: var(--gm-bg);
  border-bottom: 1px solid var(--gm-border);
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior-x: contain;
}
.gm-page-tabs::-webkit-scrollbar {
  display: none;
}
.gm-page-tab {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 34px;
  max-width: 240px;
  padding: 0 3px 0 10px;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 8px 8px 0 0;
  color: var(--gm-text-secondary);
  transition: background 0.15s ease, color 0.15s ease;
}
.gm-page-tab:hover {
  background: var(--gm-surface-2);
  color: var(--gm-text);
}
.gm-page-tab.active {
  position: relative;
  background: var(--gm-surface);
  border-color: var(--gm-border);
  color: var(--gm-text);
  box-shadow: inset 0 2px 0 var(--gm-primary);
}
.gm-page-tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1px;
  background: var(--gm-surface);
}
.gm-page-tab-main {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12.5px;
  height: 100%;
  min-width: 0;
  padding: 0 4px 0 0;
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  text-align: left;
}
.gm-page-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gm-page-tab-close {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--gm-text-tertiary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 12px;
}
.gm-page-tab-close:hover {
  background: var(--gm-primary-soft);
  color: var(--gm-primary);
}
@media (max-width: 640px) {
  .gm-page-tabs {
    padding: 5px 10px 0;
  }
  .gm-page-tab {
    height: 32px;
    max-width: 190px;
  }
}
</style>
