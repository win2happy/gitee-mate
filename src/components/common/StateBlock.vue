<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(
  defineProps<{
    loading?: boolean
    error?: string
    errorCode?: string
    empty?: boolean
    emptyText?: string
    emptyHint?: string
    loadingText?: string
  }>(),
  { loading: false, error: '', errorCode: '', empty: false, emptyText: '', emptyHint: '', loadingText: '' },
)
defineEmits<{ (e: 'retry'): void }>()

const { t } = useI18n()

const errorMessage = computed(() => {
  if (props.errorCode) {
    const key = `error.${props.errorCode}`
    const translated = t(key)
    if (translated !== key) {
      return props.error && props.error !== translated ? `${translated}（${props.error}）` : translated
    }
  }
  return props.error || t('common.loadingFailed')
})
</script>

<template>
  <div v-if="loading" class="gm-empty" role="status" aria-live="polite">
    <el-icon class="is-loading" :size="28"><Loading /></el-icon>
    <p>{{ loadingText || t('common.loading') }}</p>
  </div>
  <div v-else-if="error" class="gm-empty" role="alert">
    <el-icon class="gm-empty-icon"><CircleClose /></el-icon>
    <p>{{ errorMessage }}</p>
    <p v-if="errorCode" class="gm-small gm-tertiary">{{ errorCode }}</p>
    <el-button size="small" @click="$emit('retry')">{{ t('common.retry') }}</el-button>
  </div>
  <div v-else-if="empty" class="gm-empty">
    <el-icon class="gm-empty-icon"><FolderOpened /></el-icon>
    <p>{{ emptyText || t('common.noData') }}</p>
    <p v-if="emptyHint" class="gm-small gm-tertiary">{{ emptyHint }}</p>
    <slot name="empty" />
  </div>
  <slot v-else />
</template>
