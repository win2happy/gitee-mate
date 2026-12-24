<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { renderAsync } from 'docx-preview'

/**
 * Word（.docx）本地预览：docx-preview 解析 OOXML 并在容器内渲染分页文档，
 * 不请求任何在线 Office 服务；内嵌图片以 data URL 渲染。
 */
const props = defineProps<{ blob: Blob; filename?: string }>()
const { t } = useI18n()

const containerRef = ref<HTMLElement | null>(null)
const loading = ref(true)
const error = ref('')
let seq = 0
let resizeTimer: ReturnType<typeof setTimeout> | undefined

/** 窄屏下按容器宽度缩放文档页面，避免大页面横向溢出 */
function fitDocxZoom() {
  const el = containerRef.value
  if (!el) return
  const wrapper = el.querySelector<HTMLElement>('.docx-wrapper')
  const section = el.querySelector<HTMLElement>('.docx-wrapper > section.docx')
  if (!wrapper || !section) return
  wrapper.style.zoom = ''
  const available = el.clientWidth - 16
  const natural = section.offsetWidth
  const ratio = available > 0 ? available / natural : 1
  if (ratio < 0.75) {
    // 手机等极窄宽度下不强行缩小到难以阅读，保持原尺寸由容器横向滚动
    wrapper.style.zoom = ''
  } else if (natural > available + 2) {
    wrapper.style.zoom = String(Math.max(0.3, ratio))
  }
}

function onWindowResize() {
  if (resizeTimer) clearTimeout(resizeTimer)
  resizeTimer = setTimeout(fitDocxZoom, 150)
}

async function render() {
  const el = containerRef.value
  if (!el) return
  const run = ++seq
  loading.value = true
  error.value = ''
  el.innerHTML = ''
  try {
    const buffer = await props.blob.arrayBuffer()
    if (run !== seq) return
    await renderAsync(buffer, el, undefined, {
      className: 'docx',
      inWrapper: true,
      breakPages: true,
      ignoreWidth: false,
      ignoreHeight: false,
      ignoreFonts: false,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true,
      useBase64URL: true,
      ignoreLastRenderedPageBreak: true,
    })
    if (run !== seq) return
    fitDocxZoom()
  } catch (err) {
    if (run !== seq) return
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (run === seq) loading.value = false
  }
}

onMounted(() => {
  window.addEventListener('resize', onWindowResize)
  void render()
})

onBeforeUnmount(() => {
  seq++
  if (resizeTimer) clearTimeout(resizeTimer)
  window.removeEventListener('resize', onWindowResize)
  if (containerRef.value) containerRef.value.innerHTML = ''
})

watch(
  () => props.blob,
  () => {
    void render()
  },
)
</script>

<template>
  <div class="gm-docx-preview">
    <div v-if="loading && !error" class="gm-small gm-muted gm-docx-status">{{ t('common.loading') }}</div>
    <div v-if="error" class="gm-docx-status">
      <p class="gm-small" style="margin: 0; color: var(--gm-danger)">{{ t('code.previewFailed', { message: error }) }}</p>
      <el-button size="small" style="margin-top: 8px" @click="render">{{ t('common.retry') }}</el-button>
    </div>
    <div ref="containerRef" class="gm-docx-body" :class="{ 'is-loading': loading }" />
  </div>
</template>

<style scoped>
.gm-docx-preview {
  position: relative;
  min-width: 0;
}
.gm-docx-status {
  padding: 24px 16px;
  text-align: center;
}
.gm-docx-body {
  max-height: 74vh;
  overflow: auto;
  padding: 8px;
  background: var(--gm-surface-2);
}
.gm-docx-body.is-loading {
  display: none;
}
.gm-docx-body :deep(.docx-wrapper) {
  background: transparent !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.gm-docx-body :deep(.docx-wrapper > section.docx) {
  margin: 0 !important;
  box-shadow: var(--gm-shadow);
  flex: none;
}
@media (max-width: 640px) {
  .gm-docx-body {
    max-height: 68vh;
    padding: 4px;
  }
}
</style>
