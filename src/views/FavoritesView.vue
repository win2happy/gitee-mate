<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Search, Delete, Folder, Document, View } from '@element-plus/icons-vue'
import type { FavoriteEntry, FileFavoriteEntry, Repo } from '@/shared/types'
import { formatRelative } from '@/shared/format'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useFileFavoritesStore } from '@/stores/fileFavorites'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import RepoCard from '@/components/repo/RepoCard.vue'
import StateBlock from '@/components/common/StateBlock.vue'

const { t } = useI18n()
const router = useRouter()
const accountStore = useAccountStore()
const library = useLibraryStore()
const fileFavorites = useFileFavoritesStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()

const tab = ref<'files' | 'repos'>('files')
const keyword = ref('')
const fileKindFilter = ref<'all' | 'file' | 'dir'>('all')
const groupFilter = ref('__all__')
const refreshing = ref(false)

const accountId = computed(() => accountStore.currentAccountId)
const allFileFavorites = computed(() => fileFavorites.listForAccount(accountId.value))
const allRepoFavorites = computed(() => library.favoritesFor(accountId.value))

const groupOptions = computed(() => {
  const set = new Set<string>(library.favoriteGroups)
  for (const fav of allRepoFavorites.value) if (fav.group) set.add(fav.group)
  return Array.from(set).sort((a, b) => a.localeCompare(b))
})

const filteredFileFavorites = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return allFileFavorites.value.filter((fav) => {
    if (fileKindFilter.value !== 'all' && fav.kind !== fileKindFilter.value) return false
    if (q && !`${fav.name} ${fav.path} ${fav.repoFullName}`.toLowerCase().includes(q)) return false
    return true
  })
})

const filteredRepoFavorites = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return allRepoFavorites.value.filter((entry) => {
    if (groupFilter.value === '__empty__') {
      if (entry.group) return false
    } else if (groupFilter.value !== '__all__' && entry.group !== groupFilter.value) {
      return false
    }
    if (q && !`${entry.repoFullName} ${entry.repo?.description ?? ''}`.toLowerCase().includes(q)) return false
    return true
  })
})

const filesEmptyText = computed(() => (allFileFavorites.value.length ? t('favorites.filesEmptyFiltered') : t('favorites.filesEmpty')))
const filesEmptyHint = computed(() => (allFileFavorites.value.length ? '' : t('favorites.filesEmptyHint')))
const reposEmptyText = computed(() => (allRepoFavorites.value.length ? t('favorites.reposEmptyFiltered') : t('favorites.reposEmpty')))
const reposEmptyHint = computed(() => (allRepoFavorites.value.length ? '' : t('favorites.reposEmptyHint')))

function repoOf(entry: FavoriteEntry): Repo {
  if (entry.repo) return entry.repo
  const [owner = '', name = ''] = entry.repoFullName.split('/')
  return {
    id: 0,
    owner,
    name,
    fullName: entry.repoFullName,
    htmlUrl: `https://gitee.com/${entry.repoFullName}`,
    cloneUrl: `https://gitee.com/${entry.repoFullName}.git`,
    defaultBranch: 'master',
    private: false,
    fork: false,
    archived: false,
  } as Repo
}

function openFileFavorite(fav: FileFavoriteEntry) {
  const query: Record<string, string> = { tab: 'code', path: fav.path }
  if (fav.ref) query.ref = fav.ref
  void router.push({ path: `/repos/${fav.repoFullName}`, query })
}

function openRepoFavorite(entry: FavoriteEntry | Repo) {
  const fullName = 'repoFullName' in entry ? entry.repoFullName : entry.fullName
  const [owner = '', name = ''] = fullName.split('/')
  if (!owner || !name) return
  void router.push(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`)
}

async function removeFileFavorite(fav: FileFavoriteEntry) {
  if (!accountId.value) return
  await fileFavorites.remove(accountId.value, fav.repoFullName, fav.path)
  ui.success(t('favorites.removed'))
}

async function removeRepoFavorite(entry: FavoriteEntry) {
  if (!accountId.value) return
  try {
    await ElMessageBox.confirm(t('favorites.removeRepoConfirm', { name: entry.repoFullName }), t('favorites.removeRepoConfirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  await library.removeFavorite(accountId.value, entry.repoFullName)
  ui.success(t('favorites.removed'))
}

async function changeRepoGroup(entry: FavoriteEntry, value: string) {
  if (!accountId.value) return
  await library.updateFavoriteGroup(accountId.value, entry.repoFullName, value === '__empty__' ? '' : value)
}

async function refresh() {
  refreshing.value = true
  try {
    await Promise.all([library.reload(), fileFavorites.reload()])
  } finally {
    refreshing.value = false
  }
}

onMounted(async () => {
  await Promise.all([library.init(), fileFavorites.init()])
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('favorites.title') }}</h2>
        <p class="gm-page-subtitle">
          {{ t('favorites.subtitle') }}<template v-if="accountStore.currentAccount"> · {{ accountStore.currentAccount.note || accountStore.currentAccount.login }}</template>
        </p>
      </div>
      <div class="gm-page-actions">
        <el-button :loading="refreshing" @click="refresh"><el-icon><Refresh /></el-icon><span>{{ t('common.refresh') }}</span></el-button>
      </div>
    </div>

    <div class="gm-card gm-fav-toolbar">
      <div class="gm-flex-wrap gm-flex" style="gap: 8px 12px; align-items: center">
        <div class="gm-segmented" role="tablist" :aria-label="t('favorites.tabsLabel')">
          <button type="button" role="tab" :aria-selected="tab === 'files'" :class="{ active: tab === 'files' }" @click="tab = 'files'">
            {{ t('favorites.filesTab') }}
            <span class="gm-fav-tab-count">{{ allFileFavorites.length }}</span>
          </button>
          <button type="button" role="tab" :aria-selected="tab === 'repos'" :class="{ active: tab === 'repos' }" @click="tab = 'repos'">
            {{ t('favorites.reposTab') }}
            <span class="gm-fav-tab-count">{{ allRepoFavorites.length }}</span>
          </button>
        </div>
        <div class="gm-flex" style="align-items: center; gap: 6px">
          <span class="gm-small gm-tertiary" style="white-space: nowrap">{{ tab === 'files' ? t('favorites.typeLabel') : t('favorites.groupLabel') }}</span>
          <el-select v-if="tab === 'files'" v-model="fileKindFilter" size="small" style="width: 118px" :aria-label="t('favorites.typeLabel')">
            <el-option :label="t('favorites.kindAll')" value="all" />
            <el-option :label="t('favorites.kindFile')" value="file" />
            <el-option :label="t('favorites.kindDir')" value="dir" />
          </el-select>
          <el-select v-else v-model="groupFilter" size="small" style="width: 140px" :aria-label="t('favorites.groupLabel')">
            <el-option :label="t('repo.favoriteGroupAll')" value="__all__" />
            <el-option :label="t('repo.defaultGroup')" value="__empty__" />
            <el-option v-for="g in groupOptions" :key="g" :label="g" :value="g" />
          </el-select>
        </div>
        <el-input v-model="keyword" clearable :placeholder="t('favorites.searchPlaceholder')" style="width: 240px; max-width: 100%; flex: 1 1 180px; margin-left: auto">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
      </div>
    </div>

    <!-- 文件 / 文件夹收藏 -->
    <template v-if="tab === 'files'">
      <div v-if="allFileFavorites.length" class="gm-small gm-tertiary">{{ t('favorites.fileCount', { count: filteredFileFavorites.length }) }}</div>
      <StateBlock :empty="!filteredFileFavorites.length" :empty-text="filesEmptyText" :empty-hint="filesEmptyHint">
        <div class="gm-fav-list">
          <div v-for="fav in filteredFileFavorites" :key="fav.id" class="gm-fav-row">
            <button
              type="button"
              class="gm-link-btn gm-fav-main"
              :title="`${fav.repoFullName}/${fav.path}`"
              :aria-label="`${t('favorites.open')} ${fav.name}`"
              @click="openFileFavorite(fav)"
            >
              <span class="gm-fav-icon" :class="fav.kind === 'dir' ? 'is-dir' : 'is-file'">
                <el-icon><component :is="fav.kind === 'dir' ? Folder : Document" /></el-icon>
              </span>
              <span class="gm-fav-text">
                <span class="gm-fav-name">{{ fav.name }}</span>
                <span class="gm-small gm-tertiary gm-break">{{ fav.repoFullName }}<template v-if="fav.kind === 'dir'"> / {{ fav.path }}</template></span>
              </span>
            </button>
            <div class="gm-fav-meta">
              <span class="gm-chip" :class="fav.kind === 'dir' ? 'info' : ''">{{ fav.kind === 'dir' ? t('favorites.kindDir') : t('favorites.kindFile') }}</span>
              <span v-if="fav.ref" class="gm-chip primary" :title="t('favorites.branchLabel')">{{ fav.ref }}</span>
              <span class="gm-small gm-tertiary gm-desktop-only">{{ formatRelative(fav.createdAt, settingsStore.locale) }}</span>
              <el-button size="small" @click="openFileFavorite(fav)"><el-icon><View /></el-icon><span>{{ t('favorites.open') }}</span></el-button>
              <el-button size="small" text type="danger" :title="t('favorites.remove')" :aria-label="`${t('favorites.remove')} ${fav.name}`" @click="removeFileFavorite(fav)">
                <el-icon><Delete /></el-icon>
              </el-button>
            </div>
          </div>
        </div>
      </StateBlock>
    </template>

    <!-- 仓库收藏 -->
    <template v-else>
      <div v-if="allRepoFavorites.length" class="gm-small gm-tertiary">{{ t('favorites.repoCount', { count: filteredRepoFavorites.length }) }}</div>
      <StateBlock :empty="!filteredRepoFavorites.length" :empty-text="reposEmptyText" :empty-hint="reposEmptyHint">
        <div class="gm-repo-grid">
          <RepoCard v-for="entry in filteredRepoFavorites" :key="entry.id" :repo="repoOf(entry)" @open="openRepoFavorite">
            <template #footer>
              <div class="gm-fav-repo-footer" @click.stop>
                <span class="gm-small gm-tertiary" style="white-space: nowrap">{{ t('favorites.groupLabel') }}</span>
                <el-select :model-value="entry.group || '__empty__'" size="small" style="flex: 1; min-width: 0" :aria-label="`${t('favorites.groupLabel')} ${entry.repoFullName}`" @change="changeRepoGroup(entry, $event as string)">
                  <el-option :label="t('repo.defaultGroup')" value="__empty__" />
                  <el-option v-for="g in groupOptions" :key="g" :label="g" :value="g" />
                </el-select>
                <el-button size="small" text type="danger" :title="t('favorites.remove')" :aria-label="`${t('favorites.remove')} ${entry.repoFullName}`" @click="removeRepoFavorite(entry)">
                  <el-icon><Delete /></el-icon>
                </el-button>
              </div>
            </template>
          </RepoCard>
        </div>
      </StateBlock>
    </template>
  </div>
</template>

<style scoped>
.gm-fav-tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin-left: 4px;
  border-radius: 9px;
  background: var(--gm-surface-2);
  color: var(--gm-text-tertiary);
  font-size: 11px;
  line-height: 1;
}
.gm-fav-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gm-fav-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  background: var(--gm-surface);
}
.gm-fav-row:hover {
  border-color: var(--gm-primary);
}
.gm-fav-main {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 200px;
  text-align: left;
  color: inherit;
}
.gm-fav-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  flex: none;
  font-size: 16px;
}
.gm-fav-icon.is-dir {
  background: rgba(194, 124, 14, 0.12);
  color: var(--gm-warning);
}
.gm-fav-icon.is-file {
  background: var(--gm-primary-soft);
  color: var(--gm-primary);
}
.gm-fav-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.gm-fav-name {
  font-weight: 600;
  color: var(--gm-text);
  word-break: break-all;
}
.gm-fav-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.gm-fav-toolbar {
  padding: 10px 12px;
}
.gm-fav-repo-footer {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  padding-top: 8px;
  border-top: 1px dashed var(--gm-border);
}
</style>
