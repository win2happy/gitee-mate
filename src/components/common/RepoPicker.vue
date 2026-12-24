<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { db } from '@/storage/db'
import { fetchUserRepos } from '@/api/gitee'
import { useAccountStore } from '@/stores/account'

const props = withDefaults(
  defineProps<{
    modelValue: string
    placeholder?: string
    /** 当前输入值也允许是任意分支/字符串时不启用 allow-create */
    allowCreate?: boolean
  }>(),
  { placeholder: '', allowCreate: true },
)
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()
const { t } = useI18n()
const accountStore = useAccountStore()
const options = ref<string[]>([])
const query = ref('')
const loading = ref(false)
const loaded = ref(false)

async function ensureOptions() {
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  if (loaded.value) return
  loading.value = true
  try {
    const names = new Set<string>()
    const [recent, favorites] = await Promise.all([
      db.recentRepos.where('accountId').equals(accountId).toArray(),
      db.favorites.where('accountId').equals(accountId).toArray(),
    ])
    for (const item of favorites) names.add(item.repoFullName)
    for (const item of recent.sort((a, b) => (a.visitedAt < b.visitedAt ? 1 : -1))) names.add(item.repoFullName)
    try {
      const result = await fetchUserRepos(accountId, { page: 1, perPage: 100, sort: 'updated', direction: 'desc' })
      for (const repo of result.items) names.add(repo.fullName)
    } catch {
      // 离线或权限不足时仍使用本地记录
    }
    options.value = Array.from(names)
    loaded.value = true
  } finally {
    loading.value = false
  }
}

function remoteSearch(q: string) {
  query.value = q
  void ensureOptions()
}

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = q ? options.value.filter((name) => name.toLowerCase().includes(q)) : options.value
  const result = list.slice(0, 80)
  if (props.modelValue && !result.includes(props.modelValue)) return [props.modelValue, ...result]
  return result
})

function onChange(value: string) {
  emit('update:modelValue', value || '')
}
</script>

<template>
  <el-select
    :model-value="modelValue"
    filterable
    remote
    clearable
    :allow-create="allowCreate"
    default-first-option
    :remote-method="remoteSearch"
    :loading="loading"
    :placeholder="placeholder || t('issue.selectRepoPlaceholder')"
    style="width: 100%"
    @visible-change="(visible: boolean) => visible && ensureOptions()"
    @update:model-value="onChange"
  >
    <el-option v-for="name in filtered" :key="name" :label="name" :value="name" />
  </el-select>
</template>
