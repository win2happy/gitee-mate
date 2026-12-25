<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LocalFilePreview } from '@/shared/types'
import { formatBytes } from '@/shared/format'
import { readLocalFilePreview, resolveLocalRepoFile } from '@/platform/git'
import CodeView from '@/components/common/CodeView.vue'

const props = defineProps<{
  modelValue: boolean
  repoPath: string
  filePath: string
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>()

const { t } = useI18n()
const loading = ref(false)
const error = ref('')
const result = ref<LocalFilePreview | null>(null)
let requestSeq = 0

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const fileName = computed(() => props.filePath.split(/[\\/]/).pop() || props.filePath)

async function load() {
  const seq = ++requestSeq
  result.value = null
  error.value = ''
  if (!props.repoPath || !props.filePath) return
  loading.value = true
  try {
    const preview = await readLocalFilePreview(resolveLocalRepoFile(props.repoPath, props.filePath))
    if (seq !== requestSeq) return
    result.value = preview
  } catch (err) {
    if (seq !== requestSeq) return
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

watch(
  () => [props.modelValue, props.repoPath, props.filePath] as const,
  ([open]) => {
    if (open) void load()
    else {
      requestSeq++
      loading.value = false
    }
  },
  { immediate: true },
)

function close() {
  visible.value = false
}
</script>

<template>
  <el-dialog v-model="visible" :title="t('git.contentDialogTitle')" width="min(960px, 94vw)" top="5vh" append-to-body destroy-on-close class="gm-local-preview-dialog">
    <div v-if="filePath" class="gm-flex-wrap gm-flex gm-small gm-muted gm-mb-8" style="gap: 4px 8px; align-items: center">
      <span class="gm-mono gm-break">{{ filePath }}</span>
      <span v-if="result">· {{ formatBytes(result.size) }}</span>
    </div>
    <div v-if="loading" class="gm-small gm-muted" style="padding: 24px 0; text-align: center">{{ t('git.contentLoading') }}</div>
    <el-alert v-else-if="error" type="error" :title="error || t('git.contentFailed')" :closable="false" show-icon />
    <div v-else-if="result?.kind === 'text'">
      <CodeView :code="result.text || ''" :filename="fileName" max-height="68vh" />
    </div>
    <div v-else-if="result?.kind === 'image'" style="text-align: center">
      <img :src="result.dataUrl" :alt="filePath" style="max-width: 100%; max-height: 68vh; border-radius: 6px" />
    </div>
    <div v-else-if="result?.kind === 'too-large'" class="gm-empty" style="padding: 24px">
      {{ t('git.fileTooLarge', { size: formatBytes(result.size) }) }}
    </div>
    <div v-else-if="result" class="gm-empty" style="padding: 24px">
      {{ t('git.binaryPreviewUnsupported') }}
    </div>
    <template #footer>
      <el-button @click="close">{{ t('common.close') }}</el-button>
    </template>
  </el-dialog>
</template>
