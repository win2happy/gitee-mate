<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { parsePatchHunks } from '@/shared/patch'

const props = withDefaults(
  defineProps<{
    patch?: string
    mode?: 'worktree' | 'staged' | 'other'
    busy?: boolean
    maxHeight?: string
  }>(),
  { patch: '', mode: 'other', busy: false, maxHeight: '' },
)
const emit = defineEmits<{
  (e: 'action', payload: { file: string; hunkIndex: number; action: 'stage' | 'unstage' | 'discard' }): void
}>()

const { t } = useI18n()
const hunks = computed(() => parsePatchHunks(props.patch || ''))

function runHunk(hunk: { file: string; hunkIndex: number }, action: 'stage' | 'unstage' | 'discard') {
  if (!hunk.file) return
  emit('action', { file: hunk.file, hunkIndex: hunk.hunkIndex, action })
}
</script>

<template>
  <div v-if="hunks.length" class="gm-hunk-list" :style="maxHeight ? { maxHeight, overflow: 'auto' } : undefined">
    <div v-for="hunk in hunks" :key="`${hunk.file}#${hunk.hunkIndex}`" class="gm-hunk">
      <div class="gm-hunk-head">
        <span class="gm-mono gm-small gm-ellipsis" style="min-width: 0; flex: 1" :title="hunk.file">{{ hunk.file }}</span>
        <span class="gm-small gm-tertiary">{{ t('git.hunkLabel', { index: hunk.hunkIndex + 1 }) }}</span>
        <div v-if="mode !== 'other'" class="gm-flex" style="gap: 4px; flex-shrink: 0">
          <el-button v-if="mode === 'worktree'" size="small" :disabled="busy" @click="runHunk(hunk, 'stage')">{{ t('git.hunkStage') }}</el-button>
          <el-button v-if="mode === 'staged'" size="small" :disabled="busy" @click="runHunk(hunk, 'unstage')">{{ t('git.hunkUnstage') }}</el-button>
          <el-button v-if="mode === 'worktree'" size="small" type="danger" plain :disabled="busy" @click="runHunk(hunk, 'discard')">{{ t('git.hunkDiscard') }}</el-button>
        </div>
      </div>
      <div class="gm-diff-body gm-hunk-body">
        <div class="gm-diff-line hunk">
          <span class="ln old" /><span class="ln new" /><span class="txt">{{ hunk.header }}</span>
        </div>
        <div v-for="(line, idx) in hunk.lines" :key="idx" class="gm-diff-line" :class="line.type">
          <span class="ln old">{{ line.oldNo }}</span>
          <span class="ln new">{{ line.newNo }}</span>
          <span class="txt">{{ line.text || ' ' }}</span>
        </div>
      </div>
    </div>
  </div>
  <div v-else-if="patch" class="gm-empty" style="padding: 16px">{{ t('git.hunkNoHunks') }}</div>
</template>

<style scoped>
.gm-hunk-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gm-hunk {
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  overflow: hidden;
  background: var(--gm-surface);
}
.gm-hunk-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: var(--gm-surface-2);
  border-bottom: 1px solid var(--gm-border);
  flex-wrap: wrap;
}
.gm-hunk-body {
  border: none;
  border-radius: 0;
}
</style>
