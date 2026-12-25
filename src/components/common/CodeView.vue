<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { detectLanguage, highlightToLines } from '@/shared/highlight'
import { copyToClipboard } from '@/shared/format'
import { useUiStore } from '@/stores/ui'

const props = withDefaults(
  defineProps<{
    code: string
    filename?: string
    language?: string
    initialLines?: number
    chunkSize?: number
    maxHeight?: string
    showToolbar?: boolean
  }>(),
  { filename: '', language: '', initialLines: 800, chunkSize: 800, maxHeight: '', showToolbar: true },
)

const { t } = useI18n()
const ui = useUiStore()
const bodyRef = ref<HTMLElement | null>(null)
const visibleCount = ref(props.initialLines)
const wrap = ref(false)
const searchQuery = ref('')
const activeHitIndex = ref(0)

const language = computed(() => detectLanguage(props.filename, props.language))
const highlighted = computed(() => highlightToLines(props.code ?? '', language.value))
const lines = computed(() => highlighted.value.lines)
const shownLines = computed(() => lines.value.slice(0, visibleCount.value))
const hasMore = computed(() => visibleCount.value < lines.value.length)
const rawLines = computed(() => (props.code ?? '').split(/\r?\n/))
const searchHits = computed<number[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return []
  const hits: number[] = []
  rawLines.value.forEach((line, idx) => {
    if (line.toLowerCase().includes(q)) hits.push(idx)
  })
  return hits
})
const hitSet = computed(() => new Set(searchHits.value))
const activeHitLine = computed(() => searchHits.value[activeHitIndex.value] ?? null)

async function revealLine(line: number) {
  if (line >= visibleCount.value) visibleCount.value = Math.min(lines.value.length, line + 1)
  await nextTick()
  bodyRef.value?.querySelector<HTMLElement>(`tr[data-line="${line}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

function jumpHit(step: number) {
  if (!searchHits.value.length) return
  activeHitIndex.value = (activeHitIndex.value + step + searchHits.value.length) % searchHits.value.length
  const line = searchHits.value[activeHitIndex.value]
  if (line !== undefined) void revealLine(line)
}

watch(
  () => props.code,
  () => {
    visibleCount.value = props.initialLines
    searchQuery.value = ''
    activeHitIndex.value = 0
  },
)
watch(
  () => props.filename,
  () => {
    visibleCount.value = props.initialLines
    searchQuery.value = ''
    activeHitIndex.value = 0
  },
)
watch(searchQuery, () => {
  activeHitIndex.value = 0
  if (searchHits.value.length) void revealLine(searchHits.value[0])
})

function loadMore() {
  visibleCount.value = Math.min(lines.value.length, visibleCount.value + props.chunkSize)
}

async function copyContent() {
  const selection = window.getSelection()
  const selectedText = selection?.toString() ?? ''
  let text = props.code ?? ''
  if (selectedText && bodyRef.value && selection?.anchorNode && bodyRef.value.contains(selection.anchorNode)) {
    text = selectedText
  }
  const ok = await copyToClipboard(text)
  if (ok) ui.success(t('common.copied'))
  else ui.error(t('common.copyFailed'))
}
</script>

<template>
  <div class="gm-code-view">
    <div v-if="showToolbar" class="gm-code-toolbar">
      <span v-if="filename" class="gm-mono gm-ellipsis" style="max-width: 50%">{{ filename }}</span>
      <span class="gm-chip" v-if="language">{{ language }}</span>
      <span class="gm-tertiary gm-small">{{ t('code.linesShown', { shown: shownLines.length, total: lines.length }) }}</span>
      <span style="flex: 1" />
      <div class="gm-code-find">
        <el-input
          v-model="searchQuery"
          size="small"
          clearable
          :placeholder="t('code.findInFile')"
          :aria-label="t('code.findInFile')"
          style="width: 140px"
        />
        <span class="gm-small gm-tertiary">{{ searchHits.length ? `${activeHitIndex + 1}/${searchHits.length}` : '0/0' }}</span>
        <el-button size="small" text :disabled="!searchHits.length" :title="t('code.findPrev')" :aria-label="t('code.findPrev')" @click="jumpHit(-1)">
          <el-icon><ArrowUp /></el-icon>
        </el-button>
        <el-button size="small" text :disabled="!searchHits.length" :title="t('code.findNext')" :aria-label="t('code.findNext')" @click="jumpHit(1)">
          <el-icon><ArrowDown /></el-icon>
        </el-button>
      </div>
      <el-button size="small" text @click="wrap = !wrap">
        {{ wrap ? t('code.unwrap') : t('code.wrap') }}
      </el-button>
      <el-tooltip :content="t('code.copySelectionHint')" placement="top">
        <el-button size="small" text @click="copyContent">
          <el-icon><CopyDocument /></el-icon>
          <span style="margin-left: 4px">{{ t('common.copy') }}</span>
        </el-button>
      </el-tooltip>
    </div>
    <div ref="bodyRef" class="gm-code-body" :class="{ 'gm-code-wrap': wrap }" :style="maxHeight ? { maxHeight } : undefined" tabindex="0">
      <table class="gm-code-table" role="presentation">
        <tbody>
          <tr
            v-for="(line, idx) in shownLines"
            :key="idx"
            :data-line="idx"
            :class="{ 'is-search-hit': hitSet.has(idx), 'is-search-active': activeHitLine === idx }"
          >
            <td class="lineno" aria-hidden="true">{{ idx + 1 }}</td>
            <td class="code" v-html="line || ' '" />
          </tr>
        </tbody>
      </table>
      <div v-if="hasMore" style="padding: 10px; text-align: center; border-top: 1px solid var(--gm-code-border)">
        <el-button size="small" @click="loadMore">{{ t('code.loadMoreLines') }}（{{ lines.length - shownLines.length }}）</el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gm-code-find {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.gm-code-view :deep(tr.is-search-hit td.code) {
  background: rgba(230, 162, 60, 0.18);
}
.gm-code-view :deep(tr.is-search-active td.code) {
  background: rgba(230, 162, 60, 0.38);
  outline: 1px solid var(--gm-warning);
}
@media (max-width: 640px) {
  .gm-code-find {
    width: 100%;
    order: 5;
  }
  .gm-code-find :deep(.el-input) {
    flex: 1;
    width: auto !important;
  }
}
</style>
