<script setup lang="ts">
import { computed, ref, watch } from 'vue'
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

const language = computed(() => detectLanguage(props.filename, props.language))
const highlighted = computed(() => highlightToLines(props.code ?? '', language.value))
const lines = computed(() => highlighted.value.lines)
const shownLines = computed(() => lines.value.slice(0, visibleCount.value))
const hasMore = computed(() => visibleCount.value < lines.value.length)

watch(
  () => props.code,
  () => {
    visibleCount.value = props.initialLines
  },
)
watch(
  () => props.filename,
  () => {
    visibleCount.value = props.initialLines
  },
)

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
          <tr v-for="(line, idx) in shownLines" :key="idx">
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
