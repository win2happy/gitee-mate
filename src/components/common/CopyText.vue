<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { copyToClipboard } from '@/shared/format'
import { useUiStore } from '@/stores/ui'

const props = withDefaults(
  defineProps<{
    text: string
    label?: string
    tooltip?: string
    iconOnly?: boolean
    size?: 'small' | 'default' | 'large'
    link?: boolean
    disabled?: boolean
  }>(),
  { label: '', tooltip: '', iconOnly: false, size: 'small', link: false, disabled: false },
)
const emit = defineEmits<{ (e: 'copied'): void }>()
const { t } = useI18n()
const ui = useUiStore()

async function copy() {
  if (props.disabled) return
  const ok = await copyToClipboard(props.text || '')
  if (ok) {
    ui.success(t('common.copied'))
    emit('copied')
  } else {
    ui.error(t('common.copyFailed'))
  }
}
</script>

<template>
  <el-tooltip :content="tooltip || t('common.copy')" placement="top" :disabled="!tooltip && !iconOnly">
    <el-button v-if="link" link :size="size" :disabled="disabled" class="gm-copy-btn" :aria-label="tooltip || label || t('common.copy')" @click.stop="copy">
      <el-icon><CopyDocument /></el-icon>
      <span v-if="!iconOnly && label" style="margin-left: 4px">{{ label }}</span>
    </el-button>
    <el-button v-else :size="size" :disabled="disabled" :circle="iconOnly" :aria-label="tooltip || label || t('common.copy')" @click.stop="copy">
      <el-icon><CopyDocument /></el-icon>
      <span v-if="!iconOnly && label" style="margin-left: 4px">{{ label }}</span>
    </el-button>
  </el-tooltip>
</template>

<style scoped>
.gm-copy-btn {
  padding: 0 4px;
}
</style>
