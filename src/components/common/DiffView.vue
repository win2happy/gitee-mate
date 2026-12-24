<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

interface DiffLine {
  type: 'add' | 'del' | 'hunk' | 'meta' | 'context'
  oldNo: string
  newNo: string
  text: string
}

const props = withDefaults(
  defineProps<{
    patch?: string
    initialLines?: number
    maxHeight?: string
  }>(),
  { patch: '', initialLines: 800, maxHeight: '' },
)

const { t } = useI18n()
const visible = ref(props.initialLines)

watch(
  () => props.patch,
  () => {
    visible.value = props.initialLines
  },
)

const parsed = computed<DiffLine[]>(() => {
  const text = (props.patch ?? '').replace(/\r\n/g, '\n')
  if (!text) return []
  const result: DiffLine[] = []
  let oldNo = 0
  let newNo = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('@@')) {
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      if (m) {
        oldNo = Number(m[1])
        newNo = Number(m[2])
      }
      result.push({ type: 'hunk', oldNo: '', newNo: '', text: line })
    } else if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file') ||
      line.startsWith('deleted file') ||
      line.startsWith('similarity index') ||
      line.startsWith('rename from') ||
      line.startsWith('rename to') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('Binary files') ||
      line.startsWith('\\ No newline')
    ) {
      result.push({ type: 'meta', oldNo: '', newNo: '', text: line })
    } else if (line.startsWith('+')) {
      result.push({ type: 'add', oldNo: '', newNo: String(newNo++), text: line.slice(1) })
    } else if (line.startsWith('-')) {
      result.push({ type: 'del', oldNo: String(oldNo++), newNo: '', text: line.slice(1) })
    } else {
      const content = line.startsWith(' ') ? line.slice(1) : line
      result.push({ type: 'context', oldNo: String(oldNo++), newNo: String(newNo++), text: content })
    }
  }
  return result
})

const shown = computed(() => parsed.value.slice(0, visible.value))
const hasMore = computed(() => parsed.value.length > visible.value)
</script>

<template>
  <div v-if="parsed.length" class="gm-diff-body" :style="maxHeight ? { maxHeight } : undefined" tabindex="0">
    <div v-for="(line, idx) in shown" :key="idx" class="gm-diff-line" :class="line.type">
      <span class="ln old">{{ line.oldNo }}</span>
      <span class="ln new">{{ line.newNo }}</span>
      <span class="txt">{{ line.text || ' ' }}</span>
    </div>
    <div v-if="hasMore" style="padding: 8px; text-align: center; background: var(--gm-surface-2)">
      <el-button size="small" @click="visible = parsed.length">{{ t('pr.showAll') }}（{{ parsed.length - shown.length }}）</el-button>
    </div>
  </div>
</template>
