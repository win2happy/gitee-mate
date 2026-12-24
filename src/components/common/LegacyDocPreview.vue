<script setup lang="ts">
import { defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { FullScreen, Close } from '@element-plus/icons-vue'
import { useFullscreenPreview } from '@/composables/useFullscreenPreview'
import { extractLegacyDoc, type LegacyDocExtractResult } from '@/shared/legacyDoc'

/**
 * 旧版 Word（.doc）本地预览：解析 OLE 复合文档并按片段表提取正文文本，
 * 支持 UTF-16LE 与压缩片段；实际为 docx / RTF / HTML 的 .doc 自动降级处理。
 */
const props = defineProps<{ blob: Blob; filename?: string }>()
const { t } = useI18n()

const DocxPreview = defineAsyncComponent(() => import('@/components/common/DocxPreview.vue'))

const bodyRef = ref<HTMLElement | null>(null)
const { isFullscreen, toggle: toggleFullscreen } = useFullscreenPreview((full) => {
  if (full) void nextTick(() => bodyRef.value?.focus({ preventScroll: true }))
})
const loading = ref(true)
const error = ref('')
const result = ref<LegacyDocExtractResult | null>(null)
const renamedDocx = ref(false)
let seq = 0

async function load() {
  const run = ++seq
  loading.value = true
  error.value = ''
  result.value = null
  renamedDocx.value = false
  try {
    const data = new Uint8Array(await props.blob.arrayBuffer())
    if (run !== seq) return
    result.value = extractLegacyDoc(data)
  } catch (err) {
    if (run !== seq) return
    const code = (err as { code?: string })?.code
    if (code === 'DOCX_RENAMED') {
      renamedDocx.value = true
      return
    }
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (run === seq) loading.value = false
  }
}

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  seq++
})

watch(
  () => props.blob,
  () => {
    void load()
  },
)
</script>

<template>
  <div class="gm-legacy-doc-preview" :class="{ 'is-fullscreen': isFullscreen }">
    <template v-if="renamedDocx">
      <DocxPreview :blob="blob" :filename="filename" />
    </template>
    <template v-else>
      <div class="gm-legacy-toolbar">
        <span class="gm-small gm-tertiary gm-ellipsis gm-legacy-name" :title="filename">{{ filename }}</span>
        <span class="gm-toolbar-spacer" />
        <span class="gm-chip">{{ t('code.legacyDocBadge') }}</span>
        <el-button
          size="small"
          text
          :aria-label="isFullscreen ? t('code.exitFullscreen') : t('code.fullscreenPreview')"
          :title="isFullscreen ? t('code.exitFullscreen') : t('code.fullscreenPreview')"
          @click="toggleFullscreen"
        >
          <el-icon><component :is="isFullscreen ? Close : FullScreen" /></el-icon>
        </el-button>
      </div>
      <div v-if="loading" class="gm-legacy-status gm-small gm-muted">{{ t('common.loading') }}</div>
      <div v-else-if="error" class="gm-legacy-status">
        <p class="gm-small" style="margin: 0; color: var(--gm-danger)">{{ t('code.previewFailed', { message: error }) }}</p>
        <el-button size="small" style="margin-top: 8px" @click="load">{{ t('common.retry') }}</el-button>
      </div>
      <template v-else-if="result">
        <div class="gm-legacy-hint gm-small">{{ t('code.legacyDocHint') }}</div>
        <div v-if="result.truncated" class="gm-legacy-truncated gm-small">{{ t('code.legacyDocTruncated', { count: 200000 }) }}</div>
        <div ref="bodyRef" class="gm-legacy-body" tabindex="-1">
          <pre class="gm-legacy-text">{{ result.text }}</pre>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.gm-legacy-doc-preview {
  min-width: 0;
}
.gm-legacy-doc-preview.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-legacy-doc-preview.is-fullscreen .gm-legacy-toolbar {
  flex: none;
  padding: 8px 14px;
}
.gm-legacy-doc-preview.is-fullscreen .gm-legacy-name {
  display: inline;
  max-width: 42vw;
}
.gm-legacy-doc-preview.is-fullscreen .gm-legacy-hint,
.gm-legacy-doc-preview.is-fullscreen .gm-legacy-truncated {
  flex: none;
}
.gm-legacy-doc-preview.is-fullscreen .gm-legacy-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
.gm-legacy-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--gm-code-border);
  background: var(--gm-surface);
}
.gm-legacy-name {
  max-width: 280px;
  min-width: 0;
}
.gm-legacy-status {
  padding: 24px 16px;
  text-align: center;
}
.gm-legacy-hint {
  padding: 6px 10px;
  color: var(--gm-text-secondary);
  background: var(--gm-surface-2);
  border-bottom: 1px solid var(--gm-border);
}
.gm-legacy-truncated {
  padding: 6px 10px;
  color: var(--gm-warning);
  border-bottom: 1px solid var(--gm-border);
}
.gm-legacy-body {
  max-height: 70vh;
  overflow: auto;
  padding: 14px 16px;
  background: var(--gm-code-bg, var(--gm-surface));
}
.gm-legacy-body:focus {
  outline: none;
}
.gm-legacy-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--gm-font-ui, inherit);
  font-size: 14px;
  line-height: 1.75;
  color: var(--gm-text);
}
@media (max-width: 640px) {
  .gm-legacy-toolbar {
    padding: 6px 8px;
  }
  .gm-legacy-name {
    display: none;
  }
  .gm-legacy-doc-preview.is-fullscreen .gm-legacy-body {
    max-height: none;
  }
  .gm-legacy-body {
    max-height: 64vh;
    padding: 10px 12px;
  }
  .gm-legacy-text {
    font-size: 13.5px;
    line-height: 1.7;
  }
}
</style>
