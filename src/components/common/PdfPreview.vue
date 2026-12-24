<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as pdfjs from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { ArrowLeft, ArrowRight, ZoomIn, ZoomOut, Refresh, FullScreen, Close } from '@element-plus/icons-vue'
import { useFullscreenPreview } from '@/composables/useFullscreenPreview'
import type { PDFDocumentProxy } from 'pdfjs-dist'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

/**
 * PDF 本地预览：使用 pdf.js 将页面渲染到 canvas，不依赖任何在线 Office / PDF 服务。
 * 支持上下翻页、缩放与适应宽度。
 */
const props = defineProps<{ blob: Blob; filename?: string }>()
const { t } = useI18n()

const containerRef = ref<HTMLElement | null>(null)
const scrollRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const loading = ref(true)
const rendering = ref(false)
const error = ref('')
const pageCount = ref(0)
const currentPage = ref(1)
const zoom = ref(1)

const doc = shallowRef<PDFDocumentProxy | null>(null)
let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null
let renderTask: { cancel: () => void } | null = null
let renderSeq = 0
let resizeTimer: ReturnType<typeof setTimeout> | undefined

const canPrev = computed(() => currentPage.value > 1)
const canNext = computed(() => currentPage.value < pageCount.value)

/** 全屏预览：铺满视口后按新的容器宽度重新渲染画布；方向键 / PageUp / PageDown / Home / End 翻页 */
const { isFullscreen, toggle: toggleFullscreen } = useFullscreenPreview(
  () => {
    void nextTick(() => {
      if (doc.value) void renderPage()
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
      jumpToPage(pageCount.value)
      return true
    }
    return false
  },
)

function cancelRender() {
  renderSeq++
  if (renderTask) {
    try {
      renderTask.cancel()
    } catch {
      // ignore
    }
    renderTask = null
  }
}

async function renderPage() {
  const pdfDoc = doc.value
  const canvas = canvasRef.value
  const container = containerRef.value
  if (!pdfDoc || !canvas || !container) return
  const seq = ++renderSeq
  rendering.value = true
  try {
    if (renderTask) {
      try {
        renderTask.cancel()
      } catch {
        // ignore
      }
      renderTask = null
    }
    const page = await pdfDoc.getPage(currentPage.value)
    if (seq !== renderSeq) return
    const base = page.getViewport({ scale: 1 })
    const maxWidth = Math.max(240, container.clientWidth - 24)
    const fitScale = maxWidth / base.width
    const viewport = page.getViewport({ scale: fitScale * zoom.value })
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
    canvas.style.width = `${Math.floor(viewport.width)}px`
    canvas.style.height = `${Math.floor(viewport.height)}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const task = page.render({
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    })
    renderTask = task
    await task.promise
    if (renderTask === task) renderTask = null
  } catch (err) {
    if (seq !== renderSeq) return
    const name = (err as { name?: string })?.name
    if (name === 'RenderingCancelledException') return
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    if (seq === renderSeq) rendering.value = false
  }
}

async function destroyDoc() {
  cancelRender()
  if (loadingTask) {
    try {
      await loadingTask.destroy()
    } catch {
      // ignore
    }
    loadingTask = null
  }
  if (doc.value) {
    try {
      await doc.value.destroy()
    } catch {
      // ignore
    }
    doc.value = null
  }
}

async function load() {
  loading.value = true
  error.value = ''
  pageCount.value = 0
  currentPage.value = 1
  zoom.value = 1
  await destroyDoc()
  try {
    const data = new Uint8Array(await props.blob.arrayBuffer())
    loadingTask = pdfjs.getDocument({ data, isEvalSupported: false })
    const pdfDoc = await loadingTask.promise
    doc.value = pdfDoc
    pageCount.value = pdfDoc.numPages
    loading.value = false
    await nextTick()
    await renderPage()
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
    loading.value = false
  }
}

function jumpToPage(target: number) {
  const total = Math.max(1, pageCount.value)
  const next = Math.min(Math.max(1, Math.floor(Number.isFinite(target) ? target : 1)), total)
  if (next === currentPage.value) return
  currentPage.value = next
  if (scrollRef.value) scrollRef.value.scrollTop = 0
  void renderPage()
}

function goToPage(delta: number) {
  jumpToPage(currentPage.value + delta)
}

function onPageInput(event: Event) {
  const input = event.target as HTMLInputElement | null
  if (!input) return
  const value = Number(input.value)
  if (Number.isFinite(value) && value >= 1) jumpToPage(value)
  input.value = String(currentPage.value)
}

function zoomBy(delta: number) {
  zoom.value = Math.min(3, Math.max(0.5, +(zoom.value + delta).toFixed(2)))
  void renderPage()
}

function fitWidth() {
  zoom.value = 1
  void renderPage()
}

function onWindowResize() {
  if (resizeTimer) clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    if (doc.value) void renderPage()
  }, 200)
}

onMounted(() => {
  window.addEventListener('resize', onWindowResize)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize)
  if (resizeTimer) clearTimeout(resizeTimer)
  void destroyDoc()
})

watch(
  () => props.blob,
  () => {
    void load()
  },
)
</script>

<template>
  <div class="gm-pdf-preview" :class="{ 'is-fullscreen': isFullscreen }">
    <div class="gm-pdf-toolbar">
      <span class="gm-small gm-tertiary gm-ellipsis gm-pdf-name" :title="filename">{{ filename }}</span>
      <span class="gm-toolbar-spacer" />
      <div class="gm-pdf-group">
        <el-button size="small" :disabled="!canPrev || loading" :aria-label="t('code.pdfPrev')" :title="t('code.pdfPrev')" @click="goToPage(-1)">
          <el-icon><ArrowLeft /></el-icon>
        </el-button>
        <label class="gm-small gm-pdf-pages gm-page-jump" :title="t('code.jumpPage')">
          <span class="gm-tertiary">{{ t('code.pagePrefix') }}</span>
          <input
            class="gm-page-input"
            type="number"
            inputmode="numeric"
            min="1"
            :max="Math.max(1, pageCount || 1)"
            :value="currentPage"
            :disabled="loading || pageCount <= 1"
            :aria-label="t('code.jumpPage')"
            @change="onPageInput"
            @keydown.enter.prevent="onPageInput"
            @keydown.stop
          />
          <span class="gm-tertiary">{{ t('code.pageSuffix', { total: pageCount || 0 }) }}</span>
        </label>
        <el-button size="small" :disabled="!canNext || loading" :aria-label="t('code.pdfNext')" :title="t('code.pdfNext')" @click="goToPage(1)">
          <el-icon><ArrowRight /></el-icon>
        </el-button>
      </div>
      <div class="gm-pdf-group">
        <el-button size="small" text :disabled="loading" :aria-label="t('code.pdfZoomOut')" :title="t('code.pdfZoomOut')" @click="zoomBy(-0.25)">
          <el-icon><ZoomOut /></el-icon>
        </el-button>
        <span class="gm-small gm-pdf-zoom">{{ Math.round(zoom * 100) }}%</span>
        <el-button size="small" text :disabled="loading" :aria-label="t('code.pdfZoomIn')" :title="t('code.pdfZoomIn')" @click="zoomBy(0.25)">
          <el-icon><ZoomIn /></el-icon>
        </el-button>
        <el-button size="small" text :disabled="loading" :aria-label="t('code.pdfFitWidth')" :title="t('code.pdfFitWidth')" @click="fitWidth">
          <el-icon><Refresh /></el-icon>
        </el-button>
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
    </div>

    <div v-if="loading" class="gm-pdf-status gm-small gm-muted">{{ t('common.loading') }}</div>
    <div v-else-if="error" class="gm-pdf-status">
      <p class="gm-small" style="margin: 0; color: var(--gm-danger)">{{ t('code.previewFailed', { message: error }) }}</p>
      <el-button size="small" style="margin-top: 8px" @click="load">{{ t('common.retry') }}</el-button>
    </div>
    <div v-show="!loading && !error" ref="scrollRef" class="gm-pdf-canvas-wrap">
      <div ref="containerRef" class="gm-pdf-canvas-inner">
        <canvas ref="canvasRef" :class="{ 'is-rendering': rendering }" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.gm-pdf-preview {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.gm-pdf-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--gm-code-border);
  background: var(--gm-surface);
}
.gm-pdf-name {
  max-width: 280px;
  min-width: 0;
}
.gm-pdf-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.gm-pdf-pages,
.gm-pdf-zoom {
  min-width: 54px;
  text-align: center;
  white-space: nowrap;
}
.gm-pdf-pages.gm-page-jump {
  min-width: 0;
}
.gm-pdf-status {
  padding: 24px 16px;
  text-align: center;
}
.gm-pdf-canvas-wrap {
  max-height: 74vh;
  overflow: auto;
  background: var(--gm-surface-2);
  padding: 12px;
}
.gm-pdf-canvas-inner {
  display: flex;
  justify-content: center;
  min-width: 0;
}
.gm-pdf-canvas-inner canvas {
  display: block;
  max-width: none;
  background: #fff;
  box-shadow: var(--gm-shadow);
  border-radius: 2px;
}
.gm-pdf-preview.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-pdf-preview.is-fullscreen .gm-pdf-toolbar {
  flex: none;
  padding: 8px 14px;
}
.gm-pdf-preview.is-fullscreen .gm-pdf-name {
  display: inline;
  max-width: 42vw;
}
.gm-pdf-preview.is-fullscreen .gm-pdf-canvas-wrap {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  padding: 12px;
}
@media (max-width: 640px) {
  .gm-pdf-toolbar {
    padding: 6px 8px;
  }
  .gm-pdf-name {
    display: none;
  }
  .gm-pdf-canvas-wrap {
    max-height: 68vh;
    padding: 8px;
  }
}
</style>
