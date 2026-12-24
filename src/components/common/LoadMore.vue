<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

const props = withDefaults(
  defineProps<{
    loading?: boolean
    hasMore?: boolean
    auto?: boolean
    showNoMore?: boolean
  }>(),
  { loading: false, hasMore: false, auto: true, showNoMore: false },
)
const emit = defineEmits<{ (e: 'load'): void }>()
const { t } = useI18n()
const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

function setupObserver() {
  if (observer) {
    observer.disconnect()
    observer = null
  }
  if (!props.auto || typeof IntersectionObserver === 'undefined' || !sentinel.value) return
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && props.hasMore && !props.loading) {
        emit('load')
      }
    },
    { rootMargin: '240px 0px' },
  )
  observer.observe(sentinel.value)
}

onMounted(setupObserver)
watch(
  () => [props.hasMore, props.auto],
  () => {
    setTimeout(setupObserver, 0)
  },
)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="sentinel" class="gm-load-more" style="display: flex; justify-content: center; padding: 10px 0">
    <el-button v-if="hasMore" :loading="loading" size="small" @click="$emit('load')">
      {{ loading ? t('common.loadingMore') : t('common.loadMore') }}
    </el-button>
    <span v-else-if="showNoMore" class="gm-small gm-tertiary">{{ t('common.noMore') }}</span>
  </div>
</template>
