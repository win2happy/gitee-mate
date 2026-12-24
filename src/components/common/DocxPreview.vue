<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { renderAsync } from 'docx-preview'
import { FullScreen, Close } from '@element-plus/icons-vue'
import { useFullscreenPreview } from '@/composables/useFullscreenPreview'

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

/** 全屏预览：铺满视口后按新的容器宽度重新计算页面缩放，并聚焦滚动区以支持方向键 / PageUp / PageDown 阅读 */
const { isFullscreen, toggle: toggleFullscreen } = useFullscreenPreview((full) => {
  void nextTick(() => {
    fitDocxZoom()
    if (full) containerRef.value?.focus({ preventScroll: true })
  })
})

/** 按容器可用宽度等比缩放文档页面，避免手机端页面溢出导致左侧截断或右侧留白 */
function fitDocxZoom() {
  const el = containerRef.value
  if (!el) return
  const sections = Array.from(el.querySelectorAll<HTMLElement>('.docx-wrapper > section.docx'))
  if (!sections.length) return
  // 先清除旧缩放并测量文档页面原始宽度（zoom 必须作用在 section 上，不能作用在 flex 包装层上）
  for (const section of sections) section.style.zoom = ''
  const elStyle = getComputedStyle(el)
  const wrapper = el.querySelector<HTMLElement>('.docx-wrapper')
  const wrapperStyle = wrapper ? getComputedStyle(wrapper) : null
  const paddingX =
    (parseFloat(elStyle.paddingLeft) || 0) +
    (parseFloat(elStyle.paddingRight) || 0) +
    (parseFloat(wrapperStyle?.paddingLeft ?? '0') || 0) +
    (parseFloat(wrapperStyle?.paddingRight ?? '0') || 0)
  const available = el.clientWidth - paddingX
  let natural = 0
  for (const section of sections) natural = Math.max(natural, section.offsetWidth)
  if (available <= 0 || natural <= 0) return
  const ratio = Math.min(1, available / natural)
  if (ratio < 0.999) {
    const zoom = Math.max(0.2, ratio)
    for (const section of sections) section.style.zoom = String(zoom)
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
  } catch (err) {
    if (run !== seq) return
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (run === seq) loading.value = false
  }
  // 必须等待容器结束 display:none（is-loading）后再测量宽度，否则 clientWidth 为 0 无法缩放
  if (run === seq && !error.value) {
    await nextTick()
    if (run === seq) fitDocxZoom()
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
  <div class="gm-docx-preview" :class="{ 'is-fullscreen': isFullscreen }">
    <div class="gm-docx-toolbar">
      <span class="gm-small gm-tertiary gm-ellipsis gm-docx-name" :title="filename">{{ filename }}</span>
      <span class="gm-toolbar-spacer" />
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
    <div v-if="loading && !error" class="gm-small gm-muted gm-docx-status">{{ t('common.loading') }}</div>
    <div v-if="error" class="gm-docx-status">
      <p class="gm-small" style="margin: 0; color: var(--gm-danger)">{{ t('code.previewFailed', { message: error }) }}</p>
      <el-button size="small" style="margin-top: 8px" @click="render">{{ t('common.retry') }}</el-button>
    </div>
    <div ref="containerRef" class="gm-docx-body" :class="{ 'is-loading': loading }" tabindex="-1" />
  </div>
</template>

<style scoped>
.gm-docx-preview {
  position: relative;
  min-width: 0;
}
.gm-docx-toolbar {
  display: flex;
  align-items: center;
  gap: 6px 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--gm-code-border);
  background: var(--gm-surface);
}
.gm-docx-name {
  max-width: 280px;
  min-width: 0;
}
.gm-docx-preview.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-docx-preview.is-fullscreen .gm-docx-toolbar {
  flex: none;
  padding: 8px 14px;
}
.gm-docx-preview.is-fullscreen .gm-docx-name {
  display: inline;
  max-width: 42vw;
}
.gm-docx-preview.is-fullscreen .gm-docx-body {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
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
.gm-docx-body:focus {
  outline: none;
}
.gm-docx-body :deep(.docx-wrapper) {
  background: transparent !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  /* 用 section 的左右 auto margin 居中；溢出时 auto margin 归零，避免左侧被裁切且无法滚回 */
  align-items: flex-start;
  gap: 12px;
}
.gm-docx-body :deep(.docx-wrapper > section.docx) {
  margin: 0 auto !important;
  box-shadow: var(--gm-shadow);
  flex: none;
}
@media (max-width: 640px) {
  .gm-docx-toolbar {
    padding: 6px 8px;
  }
  .gm-docx-name {
    display: none;
  }
  .gm-docx-body {
    max-height: 68vh;
    padding: 4px;
  }
  .gm-docx-preview.is-fullscreen .gm-docx-body {
    max-height: none;
  }
}
</style>
