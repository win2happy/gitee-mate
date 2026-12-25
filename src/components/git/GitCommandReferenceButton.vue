<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { QuestionFilled, Search } from '@element-plus/icons-vue'
import { GIT_COMMAND_REFERENCE } from '@/shared/gitCommandReference'

withDefaults(defineProps<{ size?: 'small' | 'default' | 'large' }>(), { size: 'default' })

const { t, locale } = useI18n()
const visible = ref(false)
const query = ref('')

const isEn = computed(() => String(locale.value || '').toLowerCase().startsWith('en'))

const groups = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return GIT_COMMAND_REFERENCE.map((group) => {
    const entries = group.entries.filter((entry) => {
      if (!keyword) return true
      return [
        entry.actionZh,
        entry.actionEn,
        entry.descZh,
        entry.descEn,
        entry.commandZh,
        entry.commandEn || '',
        group.titleZh,
        group.titleEn,
      ]
        .join(' ')
        .toLowerCase()
        .includes(keyword)
    })
    return {
      key: group.key,
      title: isEn.value ? group.titleEn : group.titleZh,
      entries: entries.map((entry) => ({
        action: isEn.value ? entry.actionEn : entry.actionZh,
        desc: isEn.value ? entry.descEn : entry.descZh,
        command: isEn.value ? entry.commandEn || entry.commandZh : entry.commandZh,
      })),
    }
  }).filter((group) => group.entries.length > 0)
})

function open() {
  query.value = ''
  visible.value = true
}
</script>

<template>
  <el-button :size="size" @click="open">
    <el-icon><QuestionFilled /></el-icon>
    <span>{{ t('git.commandRef') }}</span>
  </el-button>
  <el-dialog v-model="visible" :title="t('git.commandRefTitle')" width="min(1080px, 96vw)" top="5vh" append-to-body class="gm-command-ref-dialog">
    <div class="gm-small gm-muted" style="margin-top: -6px; margin-bottom: 10px">{{ t('git.commandRefDesc') }}</div>
    <el-input v-model="query" clearable :placeholder="t('git.commandRefSearch')" style="margin-bottom: 12px" />
    <div v-if="!groups.length" class="gm-empty" style="padding: 24px">{{ t('git.commandRefEmpty') }}</div>
    <div v-else class="gm-command-ref-body">
      <div v-for="group in groups" :key="group.key" class="gm-command-ref-group">
        <div class="gm-command-ref-group-title">{{ group.title }}</div>
        <table class="gm-command-ref-table">
          <thead>
            <tr>
              <th style="width: 24%">{{ t('git.commandRefColAction') }}</th>
              <th style="width: 31%">{{ t('git.commandRefColDesc') }}</th>
              <th>{{ t('git.commandRefColCommand') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(entry, idx) in group.entries" :key="idx">
              <td style="font-weight: 600">{{ entry.action }}</td>
              <td class="gm-small">{{ entry.desc }}</td>
              <td><code class="gm-command-ref-code">{{ entry.command }}</code></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <template #footer>
      <el-button @click="visible = false">{{ t('common.close') }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.gm-command-ref-body {
  max-height: 68vh;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.gm-command-ref-group-title {
  font-weight: 650;
  font-size: 13px;
  margin-bottom: 6px;
  color: var(--gm-text);
}
.gm-command-ref-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 12.5px;
}
.gm-command-ref-table th {
  text-align: left;
  padding: 6px 8px;
  background: var(--gm-surface-2);
  border-bottom: 1px solid var(--gm-border);
  color: var(--gm-text-secondary);
  font-weight: 600;
}
.gm-command-ref-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--gm-border);
  vertical-align: top;
  word-break: break-word;
}
.gm-command-ref-code {
  display: inline-block;
  font-family: var(--gm-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--gm-surface-2);
  border-radius: 4px;
  padding: 2px 5px;
  color: var(--gm-text);
}
</style>
