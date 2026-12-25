<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  Bell,
  Box,
  Connection,
  Document,
  Folder,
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
import type { Repo } from '@/shared/types'
import { rankFileMatches } from '@/shared/fileSearch'
import { fetchRepo, fetchRepoTree, fetchUserRepos } from '@/api/gitee'
import type { RepoTreeEntry } from '@/api/gitee'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useLibraryStore } from '@/stores/library'
import { useNotificationStore } from '@/stores/notification'
import { useFileFavoritesStore } from '@/stores/fileFavorites'

type CommandGroup = 'page' | 'action' | 'repo' | 'file'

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

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const library = useLibraryStore()
const notifications = useNotificationStore()
const fileFavorites = useFileFavoritesStore()

const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)

const isDark = computed(() => settingsStore.effectiveTheme === 'dark')

/* 当前所在仓库（仅仓库详情路由下可做文件名搜索） */
const currentRepo = computed<{ owner: string; repo: string; fullName: string } | null>(() => {
  const owner = String(route.params.owner ?? '')
  const repo = String(route.params.repo ?? '')
  return owner && repo ? { owner, repo, fullName: `${owner}/${repo}` } : null
})
const routeRef = computed(() => {
  const ref = Array.isArray(route.query.ref) ? route.query.ref[0] : route.query.ref
  return typeof ref === 'string' ? ref : ''
})
const currentTreeKey = computed(() => {
  const ctx = currentRepo.value
  const accountId = accountStore.currentAccountId || ''
  return ctx ? `${accountId}:${ctx.fullName}:${routeRef.value}` : ''
})

/* 当前仓库递归文件树（按需加载，一次打开内缓存） */
const treeEntries = ref<RepoTreeEntry[]>([])
const treeLoading = ref(false)
const treeLoadedKey = ref('')
const treeRef = ref('')
const defaultBranchCache = new Map<string, string>()
let treeSeq = 0

async function loadCurrentRepoTree() {
  const accountId = accountStore.currentAccountId
  const ctx = currentRepo.value
  const key = currentTreeKey.value
  if (!accountId || !ctx || !key || treeLoadedKey.value === key) return
  const seq = ++treeSeq
  treeLoading.value = true
  try {
    let ref = routeRef.value
    if (!ref) {
      const cacheKey = `${accountId}:${ctx.fullName}`
      ref = defaultBranchCache.get(cacheKey) || ''
      if (!ref) {
        const info = await fetchRepo(accountId, ctx.owner, ctx.repo)
        ref = info.defaultBranch || 'master'
        defaultBranchCache.set(cacheKey, ref)
      }
    }
    const result = await fetchRepoTree(accountId, ctx.owner, ctx.repo, ref)
    if (seq !== treeSeq) return
    treeEntries.value = result.items
    treeRef.value = ref
    treeLoadedKey.value = key
  } catch {
    if (seq === treeSeq) {
      treeEntries.value = []
      treeLoadedKey.value = key
    }
  } finally {
    if (seq === treeSeq) treeLoading.value = false
  }
}

/* 全部可访问仓库远程搜索（本地最近/收藏只覆盖少量仓库，需向服务端按关键词检索） */
const remoteRepos = ref<Repo[]>([])
const repoSearching = ref(false)
let repoSearchSeq = 0
let repoTimer: ReturnType<typeof setTimeout> | undefined
let repoAbort: AbortController | null = null

function cancelRepoSearch() {
  if (repoTimer !== undefined) {
    clearTimeout(repoTimer)
    repoTimer = undefined
  }
  repoAbort?.abort()
  repoAbort = null
  repoSearchSeq++
}

function scheduleRepoSearch(raw: string) {
  cancelRepoSearch()
  const keyword = raw.trim()
  const accountId = accountStore.currentAccountId
  if (!keyword || !accountId) {
    remoteRepos.value = []
    repoSearching.value = false
    return
  }
  const seq = repoSearchSeq
  repoSearching.value = true
  repoTimer = setTimeout(async () => {
    repoTimer = undefined
    const currentAccountId = accountStore.currentAccountId
    if (!currentAccountId) {
      if (seq === repoSearchSeq) repoSearching.value = false
      return
    }
    const controller = new AbortController()
    repoAbort = controller
    try {
      const result = await fetchUserRepos(
        currentAccountId,
        { q: keyword, page: 1, perPage: 20, sort: 'updated', direction: 'desc' },
        controller.signal,
      )
      if (seq !== repoSearchSeq) return
      remoteRepos.value = result.items
    } catch {
      if (seq === repoSearchSeq) remoteRepos.value = []
    } finally {
      if (seq === repoSearchSeq) repoSearching.value = false
    }
  }, 200)
}

function close() {
  emit('update:modelValue', false)
}

function navigate(path: string) {
  close()
  void router.push(path)
}

function navigateRepoFile(repoFullName: string, path: string, ref?: string) {
  close()
  const targetQuery: Record<string, string> = { tab: 'code', path }
  if (ref) targetQuery.ref = ref
  void router.push({ path: `/repos/${repoFullName}`, query: targetQuery })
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

const remoteRepoItems = computed<CommandItem[]>(() =>
  remoteRepos.value.map((repo) => ({
    id: `repo-remote:${repo.fullName}`,
    group: 'repo',
    label: repo.fullName,
    sub: repo.description || '',
    icon: FolderOpened,
    keywords: `repo ${repo.owner} ${repo.name}`,
    run: () => navigate(`/repos/${repo.fullName}`),
  })),
)

/* 文件名搜索：本账号收藏文件/文件夹 + 当前仓库递归文件树 */
const fileItems = computed<CommandItem[]>(() => {
  const q = query.value.trim()
  const accountId = accountStore.currentAccountId
  if (!q || !accountId) return []
  const items: CommandItem[] = []
  const seen = new Set<string>()

  const favMatches = rankFileMatches(
    fileFavorites.listForAccount(accountId),
    (fav) => fav.name,
    (fav) => `${fav.repoFullName}/${fav.path}`,
    q,
    12,
  )
  for (const { item: fav } of favMatches) {
    seen.add(`${fav.repoFullName}:${fav.path}`)
    items.push({
      id: `file-fav:${fav.id}`,
      group: 'file',
      label: fav.name,
      sub: `${fav.repoFullName}/${fav.path}`,
      icon: fav.kind === 'dir' ? Folder : Document,
      keywords: `file ${fav.repoFullName} ${fav.path}`,
      run: () => navigateRepoFile(fav.repoFullName, fav.path, fav.ref),
    })
  }

  const repoCtx = currentRepo.value
  if (repoCtx && treeLoadedKey.value === currentTreeKey.value) {
    const files = treeEntries.value.filter((entry) => entry.type === 'file')
    const treeMatches = rankFileMatches(files, (file) => file.name, (file) => file.path, q, 20)
    for (const { item: file } of treeMatches) {
      const key = `${repoCtx.fullName}:${file.path}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push({
        id: `file-tree:${key}`,
        group: 'file',
        label: file.name,
        sub: file.path,
        icon: Document,
        keywords: `file ${file.path}`,
        run: () => navigateRepoFile(repoCtx.fullName, file.path, treeRef.value),
      })
    }
  }
  return items
})

const filtered = computed<CommandItem[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return commands.value
  const base = commands.value.filter((item) =>
    `${item.label} ${item.sub ?? ''} ${item.keywords ?? ''} ${item.group}`.toLowerCase().includes(q),
  )
  const seenRepos = new Set(base.filter((item) => item.group === 'repo').map((item) => item.label.toLowerCase()))
  const remote = remoteRepoItems.value.filter((item) => !seenRepos.has(item.label.toLowerCase()))
  return [...base, ...remote, ...fileItems.value]
})

const hasQuery = computed(() => query.value.trim().length > 0)
const searching = computed(() => repoSearching.value || treeLoading.value)

const grouped = computed(() => {
  const result: Array<{ key: CommandGroup; label: string; items: CommandItem[] }> = []
  const labels: Record<CommandGroup, string> = {
    page: t('common.commandNavigate'),
    action: t('common.commandActions'),
    repo: hasQuery.value ? t('common.commandReposSearch') : t('common.commandRepos'),
    file: t('common.commandFiles'),
  }
  const order: CommandGroup[] = hasQuery.value ? ['page', 'action', 'repo', 'file'] : ['page', 'action', 'repo']
  for (const key of order) {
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
    if (!open) {
      cancelRepoSearch()
      remoteRepos.value = []
      repoSearching.value = false
      if (!treeEntries.value.length) treeLoadedKey.value = ''
      return
    }
    query.value = ''
    activeIndex.value = 0
    void fileFavorites.init()
    void nextTick(() => inputRef.value?.focus())
  },
)

watch(query, (value) => {
  activeIndex.value = 0
  if (!props.modelValue) return
  scheduleRepoSearch(value)
  if (value.trim()) void loadCurrentRepoTree()
})

watch(currentTreeKey, () => {
  treeSeq++
  treeEntries.value = []
  treeRef.value = ''
  treeLoading.value = false
  treeLoadedKey.value = ''
  if (props.modelValue && query.value.trim()) void loadCurrentRepoTree()
})

watch(
  () => accountStore.currentAccountId,
  () => {
    if (!props.modelValue) {
      remoteRepos.value = []
      return
    }
    scheduleRepoSearch(query.value)
  },
)

onBeforeUnmount(() => {
  cancelRepoSearch()
  treeSeq++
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
          <div v-if="!flatFiltered.length && !searching" class="gm-command-empty">{{ t('common.commandEmpty') }}</div>
          <div v-else-if="!flatFiltered.length && searching" class="gm-command-empty">{{ t('common.commandSearching') }}</div>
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
