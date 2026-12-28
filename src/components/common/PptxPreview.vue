<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, ArrowRight, FullScreen, Close } from '@element-plus/icons-vue'
import { useFullscreenPreview } from '@/composables/useFullscreenPreview'
import { init } from 'pptx-preview'
import JSZip from 'jszip'
import { buildPptxMediaIndex, resolvePptxMediaPath, type PptxMediaIndex } from '@/shared/pptxMedia'

/**
 * PowerPoint（.pptx）本地预览：纯前端解析 OOXML 并渲染幻灯片，
 * 不依赖 Office Online 等外部服务。支持逐页切换，按容器宽度自适应并保持原始宽高比。
 */
const props = defineProps<{ blob: Blob; filename?: string }>()
const { t } = useI18n()

interface PptxInternals {
  medias?: Record<string, string>
  getMedia?: (path: string) => string | undefined
}

interface ViewerLike {
  slideCount: number
  currentIndex: number
  pptx?: PptxInternals
  preview(file: ArrayBuffer): Promise<unknown>
  renderSingleSlide(index: number): void
  destroy(): void
}

/** 将 EMF / WMF 矢量图栅格化为 PNG data URL（按需加载转换器，避免增大首屏与常规 PPT 预览体积） */
async function convertVectorImage(bytes: Uint8Array): Promise<string | undefined> {
  try {
    const { convertMetafileToDataUrl } = await import('emf-converter')
    const url = await convertMetafileToDataUrl(bytes, {
      maxWidth: 2048,
      maxHeight: 2048,
      gdiAntialias: true,
    })
    return url || undefined
  } catch (error) {
    console.warn('[PptxPreview] vector image conversion failed', error)
    return undefined
  }
}

/**
 * 用 zip 包内完整的图片索引接管解析库的 getMedia：
 * 修正非 image* 命名、相对路径写法和 svg / webp / bmp 等 MIME 错误导致的图片无法显示，
 * 并把 Chromium 无法解码的 EMF / WMF 矢量图转换为 PNG。
 * 返回 true 表示接管成功（需要重绘当前页让 <img> 使用新地址）。
 */
async function patchViewerMedia(instance: ViewerLike, buffer: ArrayBuffer): Promise<boolean> {
  const internals = instance.pptx
  if (!internals) return false
  const existing: Record<string, string | undefined> = { ...(internals.medias || {}) }
  let index: PptxMediaIndex
  try {
    index = await buildPptxMediaIndex(buffer.slice(0), existing, convertVectorImage)
  } catch {
    return false
  }
  const fallback = internals.getMedia ? internals.getMedia.bind(internals) : (path: string) => existing[path]
  internals.getMedia = (path: string) => resolvePptxMediaPath(path, index) ?? fallback(path)
  return true
}

const hostRef = ref<HTMLElement | null>(null)
const loading = ref(true)
const error = ref('')
const currentPage = ref(1)
const slideCount = ref(0)
let viewer: ViewerLike | null = null
let seq = 0
let resizeTimer: ReturnType<typeof setTimeout> | undefined
let lastWidth = 0
const aspectRatio = ref(9 / 16)

/** 全屏预览：按全屏后的可用宽高重新计算幻灯片尺寸并保持当前页；方向键 / PageUp / PageDown / Home / End 翻页 */
const { isFullscreen, toggle: toggleFullscreen } = useFullscreenPreview(
  () => {
    void nextTick(() => {
      void render(currentPage.value)
    })
  },
  (event) => {
    const key = event.key
    if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp') {
      jumpToPage(currentPage.value - 1)
      return true
    }
    if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown') {
      jumpToPage(currentPage.value + 1)
      return true
    }
    if (key === 'Home') {
      jumpToPage(1)
      return true
    }
    if (key === 'End') {
      jumpToPage(slideCount.value)
      return true
    }
    return false
  },
)

function destroyViewer() {
  if (viewer) {
    try {
      viewer.destroy()
    } catch {
      // ignore
    }
    viewer = null
  }
  if (hostRef.value) hostRef.value.innerHTML = ''
}

/** 读取 ppt/presentation.xml 的幻灯片尺寸，得到真实宽高比（缺省按 16:9） */
async function detectAspect(buffer: ArrayBuffer): Promise<number> {
  try {
    const zip = await JSZip.loadAsync(buffer)
    const file = zip.file('ppt/presentation.xml')
    const xml = file ? await file.async('string') : ''
    const m = xml.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/)
    if (m) {
      const ratio = Number(m[2]) / Number(m[1])
      if (ratio > 0.3 && ratio < 2) return ratio
    }
  } catch {
    // ignore, fallback ratio
  }
  return 9 / 16
}

function stageWidth(): number {
  const ratio = aspectRatio.value || 9 / 16
  if (isFullscreen.value) {
    // 全屏时根节点 fixed 铺满视口；直接按根节点与工具栏高度计算可用区域（不受加载态高度折叠影响）
    const previewEl = hostRef.value?.closest('.gm-pptx-preview') as HTMLElement | null
    const toolbarEl = previewEl?.querySelector('.gm-pptx-toolbar') as HTMLElement | null
    const rootWidth = previewEl?.clientWidth || window.innerWidth
    const rootHeight = previewEl?.clientHeight || window.innerHeight
    const toolbarHeight = toolbarEl?.offsetHeight || 36
    const padding = 16
    const availableWidth = Math.max(200, rootWidth - padding)
    const availableHeight = Math.max(120, rootHeight - toolbarHeight - padding)
    const widthLimit = Math.min(2200, availableWidth, Math.floor(availableHeight / ratio))
    return Math.max(200, widthLimit)
  }
  const containerWidth = hostRef.value?.clientWidth || 720
  return Math.max(260, Math.min(960, Math.floor(containerWidth)))
}

async function render(keepPage = 1) {
  const host = hostRef.value
  if (!host) return
  const run = ++seq
  loading.value = true
  error.value = ''
  destroyViewer()
  try {
    const buffer = await props.blob.arrayBuffer()
    if (run !== seq) return
    const ratio = await detectAspect(buffer.slice(0))
    if (run !== seq) return
    aspectRatio.value = ratio
    const width = stageWidth()
    lastWidth = width
    const height = Math.max(120, Math.round(width * ratio))
    const instance = init(host, { width, height, mode: 'slide' }) as unknown as ViewerLike
    viewer = instance
    await instance.preview(buffer)
    if (run !== seq) return
    const mediaPatched = await patchViewerMedia(instance, buffer)
    if (run !== seq) return
    slideCount.value = instance.slideCount
    const target = Math.min(Math.max(1, keepPage), Math.max(1, instance.slideCount))
    currentPage.value = target
    if (mediaPatched || target > 1) instance.renderSingleSlide(target - 1)
    loading.value = false
  } catch (err) {
    if (run !== seq) return
    error.value = err instanceof Error ? err.message : String(err)
    loading.value = false
    destroyViewer()
  }
}

function jumpToPage(target: number) {
  const instance = viewer
  if (!instance) return
  const total = Math.max(1, instance.slideCount || 0)
  const next = Math.min(Math.max(1, Math.floor(Number.isFinite(target) ? target : 1)), total)
  if (next === currentPage.value) return
  instance.renderSingleSlide(next - 1)
  currentPage.value = next
}

function goTo(delta: number) {
  jumpToPage(currentPage.value + delta)
}

function onPageInput(event: Event) {
  const input = event.target as HTMLInputElement | null
  if (!input) return
  const value = Number(input.value)
  if (Number.isFinite(value) && value >= 1) jumpToPage(value)
  input.value = String(currentPage.value)
}

function handleResize() {
  if (resizeTimer) clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    if (!hostRef.value || loading.value) return
    if (Math.abs(stageWidth() - lastWidth) <= 24) return
    void render(currentPage.value)
  }, 250)
}

onMounted(() => {
  window.addEventListener('resize', handleResize)
  void render(1)
})

onBeforeUnmount(() => {
  seq++
  if (resizeTimer) clearTimeout(resizeTimer)
  window.removeEventListener('resize', handleResize)
  destroyViewer()
})

watch(
  () => props.blob,
  () => {
    void render(1)
  },
)
</script>

<template>
  <div class="gm-pptx-preview" :class="{ 'is-fullscreen': isFullscreen }">
    <div class="gm-pptx-toolbar">
      <span class="gm-small gm-tertiary gm-ellipsis gm-pptx-name" :title="filename">{{ filename }}</span>
      <span class="gm-toolbar-spacer" />
      <div class="gm-pptx-group">
        <el-button size="small" :disabled="loading || currentPage <= 1" :aria-label="t('code.pdfPrev')" :title="t('code.pdfPrev')" @click="goTo(-1)">
          <el-icon><ArrowLeft /></el-icon>
        </el-button>
        <label class="gm-small gm-pptx-pages gm-page-jump" :title="t('code.jumpPage')">
          <span class="gm-tertiary">{{ t('code.pagePrefix') }}</span>
          <input
            class="gm-page-input"
            type="number"
            inputmode="numeric"
            min="1"
            :max="Math.max(1, slideCount || 1)"
            :value="currentPage"
            :disabled="loading || slideCount <= 1"
            :aria-label="t('code.jumpPage')"
            @change="onPageInput"
            @keydown.enter.prevent="onPageInput"
            @keydown.stop
          />
          <span class="gm-tertiary">{{ t('code.pageSuffix', { total: slideCount || 0 }) }}</span>
        </label>
        <el-button size="small" :disabled="loading || currentPage >= slideCount" :aria-label="t('code.pdfNext')" :title="t('code.pdfNext')" @click="goTo(1)">
          <el-icon><ArrowRight /></el-icon>
        </el-button>
      </div>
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
    <div v-if="loading" class="gm-pptx-status gm-small gm-muted">{{ t('common.loading') }}</div>
    <div v-else-if="error" class="gm-pptx-status">
      <p class="gm-small" style="margin: 0; color: var(--gm-danger)">{{ t('code.previewFailed', { message: error }) }}</p>
      <el-button size="small" style="margin-top: 8px" @click="render(1)">{{ t('common.retry') }}</el-button>
    </div>
    <div class="gm-pptx-stage-wrap" :class="{ 'is-hidden': loading || !!error }">
      <div ref="hostRef" class="gm-pptx-stage" />
    </div>
  </div>
</template>

<style scoped>
.gm-pptx-preview {
  min-width: 0;
}
.gm-pptx-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--gm-code-border);
  background: var(--gm-surface);
}
.gm-pptx-name {
  max-width: 280px;
  min-width: 0;
}
.gm-pptx-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.gm-pptx-pages {
  min-width: 74px;
  text-align: center;
  white-space: nowrap;
}
.gm-pptx-pages.gm-page-jump {
  min-width: 0;
}
.gm-pptx-status {
  padding: 24px 16px;
  text-align: center;
}
.gm-pptx-stage-wrap.is-hidden {
  height: 0;
  padding-top: 0;
  padding-bottom: 0;
  overflow: hidden;
}
.gm-pptx-stage-wrap {
  max-height: 74vh;
  overflow: auto;
  padding: 12px;
  background: var(--gm-surface-2);
}
.gm-pptx-stage {
  display: flex;
  justify-content: center;
  min-width: 0;
}
.gm-pptx-stage :deep(.pptx-preview-wrapper) {
  position: relative !important;
  overflow: hidden !important;
  border-radius: 6px;
  box-shadow: var(--gm-shadow);
  max-width: 100%;
}
/* 隐藏库自带的翻页按钮与页码，使用组件工具栏统一控制 */
.gm-pptx-stage :deep(.pptx-preview-wrapper-next),
.gm-pptx-stage :deep(.pptx-preview-wrapper-pagination) {
  display: none !important;
}
.gm-pptx-preview.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-pptx-preview.is-fullscreen .gm-pptx-toolbar {
  flex: none;
  padding: 5px 12px;
  gap: 4px 8px;
}
.gm-pptx-preview.is-fullscreen .gm-pptx-name {
  display: inline;
  max-width: 42vw;
}
.gm-pptx-preview.is-fullscreen .gm-pptx-status {
  flex: 1 1 auto;
}
.gm-pptx-preview.is-fullscreen .gm-pptx-stage-wrap {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 8px;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-pptx-preview.is-fullscreen .gm-pptx-stage {
  width: 100%;
  height: 100%;
  align-items: center;
}
@media (max-width: 640px) {
  .gm-pptx-toolbar {
    padding: 6px 8px;
  }
  .gm-pptx-name {
    display: none;
  }
  .gm-pptx-stage-wrap {
    max-height: 66vh;
    padding: 8px;
  }
}
</style>
