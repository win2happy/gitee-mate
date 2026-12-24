<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Filter } from '@element-plus/icons-vue'

/**
 * 列表筛选折叠按钮：默认收起筛选条件，仅保留一行快捷输入；
 * 高亮并展示徽标表示已启用筛选条件数量。
 */
const props = withDefaults(defineProps<{ expanded: boolean; count?: number }>(), { count: 0 })
const emit = defineEmits<{ (e: 'toggle'): void }>()
const { t } = useI18n()
</script>

<template>
  <el-button
    class="gm-filter-toggle"
    :class="{ 'is-active': props.expanded || props.count > 0 }"
    size="small"
    :aria-expanded="props.expanded"
    :aria-label="t('common.filter')"
    :title="t('common.filter')"
    @click="emit('toggle')"
  >
    <el-icon><Filter /></el-icon>
    <span>{{ t('common.filter') }}</span>
    <span v-if="props.count > 0" class="gm-filter-count">{{ props.count }}</span>
  </el-button>
</template>
