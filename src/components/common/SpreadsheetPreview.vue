<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import * as XLSX from 'xlsx'
import { FullScreen, Close } from '@element-plus/icons-vue'
import { useFullscreenPreview } from '@/composables/useFullscreenPreview'

/**
 * 表格（.xlsx / .xls）本地预览：SheetJS 解析工作簿并渲染为只读表格，
 * 不依赖任何在线 Office 服务。支持多工作表切换，超大工作表按行列上限截断展示。
 */
const props = defineProps<{ blob: Blob; filename?: string }>()
const { t } = useI18n()

const MAX_ROWS = 300
const MAX_COLS = 40

const scrollRef = ref<HTMLElement | null>(null)
const { isFullscreen, toggle: toggleFullscreen } = useFullscreenPreview((full) => {
  if (full) void nextTick(() => scrollRef.value?.focus({ preventScroll: true }))
})
const loading = ref(true)
const error = ref('')
const workbook = shallowRef<XLSX.WorkBook | null>(null)
const sheetNames = ref<string[]>([])
const activeSheet = ref('')
const sheetCache = new Map<string, SheetData>()

interface SheetData {
  rows: string[][]
  colCount: number
  totalRows: number
  totalCols: number
  truncated: boolean
}

function colLabel(index: number): string {
  let n = index + 1
  let label = ''
  while (n > 0) {
    const m = (n - 1) % 26
    label = String.fromCharCode(65 + m) + label
    n = Math.floor((n - 1) / 26)
  }
  return label
}

function buildSheet(wb: XLSX.WorkBook, name: string): SheetData {
  const ws = wb.Sheets[name]
  if (!ws) return { rows: [], colCount: 0, totalRows: 0, totalCols: 0, truncated: false }
  let totalRows = 0
  let totalCols = 0
  if (ws['!ref']) {
    const range = XLSX.utils.decode_range(ws['!ref'])
    totalRows = range.e.r - range.s.r + 1
    totalCols = range.e.c - range.s.c + 1
  }
  const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: false })
  const rows = raw.slice(0, MAX_ROWS).map((row) =>
    (Array.isArray(row) ? row : []).slice(0, MAX_COLS).map((cell) => (cell === null || cell === undefined ? '' : String(cell))),
  )
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const colCount = Math.max(1, Math.min(maxCols || totalCols, MAX_COLS))
  return {
    rows,
    colCount,
    totalRows: Math.max(totalRows, raw.length),
    totalCols: Math.max(totalCols, maxCols),
    truncated: totalRows > MAX_ROWS || totalCols > MAX_COLS || raw.length > MAX_ROWS,
  }
}

const sheetData = computed<SheetData | null>(() => {
  const wb = workbook.value
  const name = activeSheet.value
  if (!wb || !name) return null
  const cached = sheetCache.get(name)
  if (cached) return cached
  const built = buildSheet(wb, name)
  sheetCache.set(name, built)
  return built
})

async function load() {
  loading.value = true
  error.value = ''
  workbook.value = null
  sheetNames.value = []
  activeSheet.value = ''
  sheetCache.clear()
  try {
    const buffer = await props.blob.arrayBuffer()
    const wb = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: true })
    workbook.value = wb
    sheetNames.value = wb.SheetNames.slice()
    activeSheet.value = wb.SheetNames[0] ?? ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})

watch(
  () => props.blob,
  () => {
    void load()
  },
)
</script>

<template>
  <div class="gm-sheet-preview" :class="{ 'is-fullscreen': isFullscreen }">
    <div v-if="loading" class="gm-sheet-status gm-small gm-muted">{{ t('common.loading') }}</div>
    <div v-else-if="error" class="gm-sheet-status">
      <p class="gm-small" style="margin: 0; color: var(--gm-danger)">{{ t('code.previewFailed', { message: error }) }}</p>
      <el-button size="small" style="margin-top: 8px" @click="load">{{ t('common.retry') }}</el-button>
    </div>
    <template v-else-if="sheetData">
      <div class="gm-sheet-toolbar">
        <div v-if="sheetNames.length > 1" class="gm-sheet-tabs" role="tablist">
          <button
            v-for="name in sheetNames"
            :key="name"
            type="button"
            role="tab"
            :aria-selected="activeSheet === name"
            :class="{ active: activeSheet === name }"
            @click="activeSheet = name"
          >
            {{ name }}
          </button>
        </div>
        <span v-else class="gm-small gm-tertiary gm-ellipsis" :title="activeSheet">{{ activeSheet }}</span>
        <span class="gm-toolbar-spacer" />
        <span class="gm-small gm-tertiary gm-sheet-meta">{{ t('code.sheetInfo', { rows: sheetData.totalRows, cols: sheetData.totalCols }) }}</span>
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
      <div v-if="sheetData.truncated" class="gm-sheet-note gm-small">
        {{ t('code.sheetTruncated', { rows: MAX_ROWS, cols: MAX_COLS }) }}
      </div>
      <div v-if="!sheetData.rows.length" class="gm-sheet-status gm-small gm-muted">{{ t('code.sheetEmpty') }}</div>
      <div v-else ref="scrollRef" class="gm-sheet-scroll" tabindex="-1">
        <table class="gm-sheet-table">
          <thead>
            <tr>
              <th class="gm-sheet-idx" scope="col">#</th>
              <th v-for="c in sheetData.colCount" :key="c" scope="col">{{ colLabel(c - 1) }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in sheetData.rows" :key="i">
              <th class="gm-sheet-idx" scope="row">{{ i + 1 }}</th>
              <td v-for="c in sheetData.colCount" :key="c">{{ row[c - 1] ?? '' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<style scoped>
.gm-sheet-preview {
  min-width: 0;
}
.gm-sheet-preview.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-sheet-preview.is-fullscreen .gm-sheet-toolbar,
.gm-sheet-preview.is-fullscreen .gm-sheet-note {
  flex: none;
}
.gm-sheet-preview.is-fullscreen .gm-sheet-toolbar {
  padding: 8px 14px;
}
.gm-sheet-preview.is-fullscreen .gm-sheet-scroll {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
}
.gm-sheet-status {
  padding: 24px 16px;
  text-align: center;
}
.gm-sheet-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--gm-code-border);
  background: var(--gm-surface);
}
.gm-sheet-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
  max-width: 100%;
}
.gm-sheet-tabs::-webkit-scrollbar {
  display: none;
}
.gm-sheet-tabs button {
  border: 1px solid transparent;
  background: transparent;
  color: var(--gm-text-secondary);
  padding: 3px 9px;
  border-radius: 5px;
  font-size: 12.5px;
  white-space: nowrap;
  cursor: pointer;
}
.gm-sheet-tabs button:hover {
  color: var(--gm-text);
}
.gm-sheet-tabs button.active {
  background: var(--gm-primary-soft);
  border-color: var(--gm-primary);
  color: var(--gm-primary);
  font-weight: 600;
}
.gm-sheet-meta {
  white-space: nowrap;
}
.gm-sheet-note {
  padding: 6px 10px;
  color: var(--gm-warning);
  background: var(--gm-surface-2);
  border-bottom: 1px solid var(--gm-border);
}
.gm-sheet-scroll {
  max-height: 72vh;
  overflow: auto;
  background: var(--gm-surface);
}
.gm-sheet-scroll:focus {
  outline: none;
}
.gm-sheet-table {
  border-collapse: separate;
  border-spacing: 0;
  font-size: 12.5px;
  min-width: 100%;
}
.gm-sheet-table th,
.gm-sheet-table td {
  padding: 5px 9px;
  border-right: 1px solid var(--gm-border);
  border-bottom: 1px solid var(--gm-border);
  white-space: nowrap;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gm-sheet-table td {
  color: var(--gm-text);
}
.gm-sheet-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--gm-surface-2);
  color: var(--gm-text-secondary);
  font-weight: 500;
  text-align: center;
}
.gm-sheet-table .gm-sheet-idx {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--gm-surface-2);
  color: var(--gm-text-tertiary);
  font-weight: 400;
  text-align: right;
  min-width: 40px;
}
.gm-sheet-table thead .gm-sheet-idx {
  z-index: 3;
  text-align: center;
}
.gm-sheet-table tbody tr:hover td {
  background: var(--gm-surface-2);
}
@media (max-width: 640px) {
  .gm-sheet-scroll {
    max-height: 66vh;
  }
  .gm-sheet-preview.is-fullscreen .gm-sheet-scroll {
    max-height: none;
  }
  .gm-sheet-toolbar {
    padding: 6px 8px;
  }
}
</style>
