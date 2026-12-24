<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Star, StarFilled } from '@element-plus/icons-vue'
import type { Repo } from '@/shared/types'
import { formatNumber, formatRelative } from '@/shared/format'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useSettingsStore } from '@/stores/settings'
import { useFavoriteActions } from '@/composables/useFavoriteActions'

const props = withDefaults(defineProps<{ repo: Repo; showFavorite?: boolean; showGroup?: boolean }>(), {
  showFavorite: true,
  showGroup: true,
})
const emit = defineEmits<{ (e: 'open', repo: Repo): void }>()

const { t } = useI18n()
const accountStore = useAccountStore()
const library = useLibraryStore()
const settingsStore = useSettingsStore()
const { toggleFavorite } = useFavoriteActions()

const favoriteEntry = computed(() => {
  if (!accountStore.currentAccountId) return undefined
  return library.getFavorite(accountStore.currentAccountId, props.repo.fullName)
})
const isFav = computed(() => !!favoriteEntry.value)

const languageColor = computed(() => {
  const palette = ['#f1e05a', '#3572A5', '#e34c26', '#563d7c', '#178600', '#3178c6', '#e34c26', '#b07219', '#701516', '#2b7489', '#00ADD8', '#dea584']
  const name = props.repo.language ?? ''
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return palette[hash % palette.length]
})

function onOpen() {
  emit('open', props.repo)
}

function onFavorite() {
  void toggleFavorite(props.repo)
}
</script>

<template>
  <article class="gm-repo-card" tabindex="0" role="link" :aria-label="repo.fullName" @click="onOpen" @keydown.enter="onOpen">
    <div class="gm-repo-card-top">
      <div class="gm-grow">
        <div class="gm-repo-name">
          <span class="gm-muted" style="font-weight: 400">{{ repo.owner }} / </span>{{ repo.humanName || repo.name }}
        </div>
        <div class="gm-flex-wrap gm-flex" style="gap: 4px; margin-top: 4px">
          <span class="gm-chip" :class="repo.private ? 'warning' : 'success'">{{ repo.private ? t('repo.private') : t('repo.public') }}</span>
          <span v-if="repo.fork" class="gm-chip info">{{ t('repo.forked') }}</span>
          <span v-if="repo.archived" class="gm-chip danger">{{ t('repo.archived') }}</span>
          <span v-if="repo.organization" class="gm-chip">{{ repo.organization }}</span>
          <span v-if="showGroup && favoriteEntry && favoriteEntry.group" class="gm-chip primary">{{ favoriteEntry.group }}</span>
        </div>
      </div>
      <el-tooltip v-if="showFavorite" :content="isFav ? t('repo.unfavorite') : t('repo.favorite')" placement="top">
        <button class="gm-icon-btn" :aria-label="isFav ? t('repo.unfavorite') : t('repo.favorite')" @click.stop="onFavorite">
          <el-icon :style="isFav ? 'color: #e6a23c' : ''"><component :is="isFav ? StarFilled : Star" /></el-icon>
        </button>
      </el-tooltip>
    </div>
    <div class="gm-repo-desc gm-clamp-2">{{ repo.description || t('common.noData') }}</div>
    <div class="gm-repo-meta">
      <span v-if="repo.language"><i class="gm-dot" :style="{ background: languageColor }" />{{ repo.language }}</span>
      <span v-if="repo.starCount !== undefined"><el-icon><Star /></el-icon>{{ formatNumber(repo.starCount, settingsStore.locale) }}</span>
      <span v-if="repo.forkCount !== undefined"><el-icon><Share /></el-icon>{{ formatNumber(repo.forkCount, settingsStore.locale) }}</span>
      <span v-if="repo.archived">{{ t('repo.archived') }}</span>
      <span style="margin-left: auto" :title="repo.pushedAt || repo.updatedAt">{{ formatRelative(repo.pushedAt || repo.updatedAt, settingsStore.locale) }}</span>
    </div>
    <slot name="footer" />
  </article>
</template>
