<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Connection, Download, FolderOpened, Link, Refresh, Delete } from '@element-plus/icons-vue'
import type { Repo } from '@/shared/types'
import { useLocalGitStore, repoNameFromUrl } from '@/stores/localGit'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { chooseDirectory, openLocalPath } from '@/platform/git'
import { isDesktop } from '@/platform/types'
import LocalWorkspace from '@/components/git/LocalWorkspace.vue'
import CopyText from '@/components/common/CopyText.vue'

const props = defineProps<{ repoInfo: Repo }>()
const emit = defineEmits<{ (e: 'updated'): void }>()

const { t } = useI18n()
const git = useLocalGitStore()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()

const desktop = isDesktop()
const selectedLocalId = ref('')
const cloneDialog = ref(false)
const cloneError = ref('')
const cloneForm = reactive({
  protocol: 'https' as 'https' | 'ssh',
  branch: '',
  parentDir: '',
})

const matchedRepos = computed(() => git.localRepos.filter((r) => r.repoFullName.toLowerCase() === props.repoInfo.fullName.toLowerCase()))
const cloneUrl = computed(() =>
  cloneForm.protocol === 'ssh'
    ? props.repoInfo.sshUrl || `git@gitee.com:${props.repoInfo.fullName}.git`
    : props.repoInfo.cloneUrl || `https://gitee.com/${props.repoInfo.fullName}.git`,
)
const targetPreview = computed(() => {
  if (!cloneForm.parentDir) return ''
  const sep = cloneForm.parentDir.includes('\\') ? '\\' : '/'
  const name = repoNameFromUrl(cloneUrl.value) || props.repoInfo.name
  return `${cloneForm.parentDir.replace(/[\\/]+$/, '')}${sep}${name}`
})

function select(id: string) {
  selectedLocalId.value = id
  void git.select(id)
}

async function chooseParentDir() {
  const dir = await chooseDirectory(t('git.parentDir'))
  if (dir) cloneForm.parentDir = dir
}

function openCloneDialog() {
  cloneForm.protocol = 'https'
  cloneForm.branch = ''
  cloneForm.parentDir = settingsStore.settings.downloadDir || ''
  cloneError.value = ''
  git.clone.text = ''
  git.clone.percent = 0
  cloneDialog.value = true
}

async function startClone() {
  if (!desktop) return
  cloneError.value = ''
  if (!cloneForm.parentDir.trim()) {
    cloneError.value = t('git.cloneNeedPath')
    return
  }
  try {
    const repo = await git.cloneRepo({
      url: cloneUrl.value,
      parentDir: cloneForm.parentDir.trim(),
      repoFullName: props.repoInfo.fullName,
      accountId: accountStore.currentAccountId || undefined,
      branch: cloneForm.branch.trim() || undefined,
      useSsh: cloneForm.protocol === 'ssh',
    })
    cloneDialog.value = false
    ui.success(t('git.cloneSuccess'))
    emit('updated')
    select(repo.id)
  } catch (err) {
    cloneError.value = err instanceof Error ? err.message : t('git.cloneFailed')
  }
}

async function unlink(repo: { id: string }) {
  await git.unlink(repo.id)
  if (selectedLocalId.value === repo.id) selectedLocalId.value = matchedRepos.value[0]?.id ?? ''
}

async function openFolder(path: string) {
  try {
    await openLocalPath(path)
  } catch (err) {
    ui.error(err instanceof Error ? err.message : t('git.openFolderFailed'))
  }
}

async function refresh() {
  if (git.selectedId) await git.refreshWorkspace(git.selectedId)
  emit('updated')
}

watch(
  matchedRepos,
  (list) => {
    if (!list.length) {
      selectedLocalId.value = ''
      return
    }
    if (!list.some((r) => r.id === selectedLocalId.value)) {
      selectedLocalId.value = list[0].id
      if (desktop) void git.select(list[0].id)
    }
  },
  { immediate: true },
)

watch(
  () => props.repoInfo.fullName,
  () => {
    const first = matchedRepos.value[0]
    if (first && desktop) select(first.id)
  },
)

onMounted(async () => {
  if (!git.initialized) await git.init()
  const first = matchedRepos.value[0]
  if (first && desktop) select(first.id)
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; min-width: 0">
    <el-alert v-if="!desktop" type="info" :closable="false" show-icon :title="t('git.localOnlyNotice')" :description="t('git.envHint')" />

    <div class="gm-card">
      <div class="gm-card-title">
        <span><el-icon><Link /></el-icon> {{ t('repo.cloneUrls') }}</span>
        <div v-if="desktop" class="gm-flex-wrap gm-flex">
          <el-button size="small" :disabled="!desktop" type="primary" @click="openCloneDialog"><el-icon><Download /></el-icon><span>{{ t('git.clone') }}</span></el-button>
          <el-button size="small" :loading="git.clone.running" @click="refresh"><el-icon><Refresh /></el-icon></el-button>
        </div>
      </div>
      <div class="gm-flex-col" style="gap: 6px">
        <div class="gm-flex">
          <span class="gm-chip" style="flex-shrink: 0">HTTPS</span>
          <span class="gm-mono gm-small gm-break gm-grow">{{ repoInfo.cloneUrl }}</span>
          <CopyText :text="repoInfo.cloneUrl" icon-only />
        </div>
        <div v-if="repoInfo.sshUrl" class="gm-flex">
          <span class="gm-chip" style="flex-shrink: 0">SSH</span>
          <span class="gm-mono gm-small gm-break gm-grow">{{ repoInfo.sshUrl }}</span>
          <CopyText :text="repoInfo.sshUrl" icon-only />
        </div>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('git.envHint') }}</div>
    </div>

    <div v-if="matchedRepos.length" class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('git.localRepos') }}（{{ matchedRepos.length }}）</span>
        <el-button size="small" @click="git.refreshAllStatuses()"><el-icon><Refresh /></el-icon><span>{{ t('git.refreshAll') }}</span></el-button>
      </div>
      <div class="gm-list">
        <div v-for="repo in matchedRepos" :key="repo.id" class="gm-list-row clickable" :class="{ active: selectedLocalId === repo.id }" role="button" tabindex="0" @click="select(repo.id)" @keydown.enter="select(repo.id)">
          <div class="gm-grow" style="min-width: 0">
            <div class="gm-flex-wrap gm-flex" style="gap: 6px">
              <span style="font-weight: 600">{{ repo.repoFullName }}</span>
              <span v-if="git.workspaces[repo.id]?.status?.branch" class="gm-chip primary">{{ git.workspaces[repo.id]?.status?.branch }}</span>
              <span v-if="git.workspaces[repo.id]?.status?.dirty" class="gm-chip warning">{{ t('git.statusDirty') }}</span>
            </div>
            <div class="gm-small gm-tertiary gm-ellipsis gm-mt-8" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ repo.localPath }}</div>
          </div>
          <div class="gm-flex">
            <el-button size="small" text @click.stop="openFolder(repo.localPath)"><el-icon><FolderOpened /></el-icon></el-button>
            <el-button size="small" text type="danger" @click.stop="unlink(repo)"><el-icon><Delete /></el-icon></el-button>
          </div>
        </div>
      </div>
    </div>
    <div v-else-if="desktop" class="gm-card">
      <div class="gm-empty">
        <el-icon class="gm-empty-icon"><Connection /></el-icon>
        <p>{{ t('git.empty') }} · {{ t('git.emptyHint') }}</p>
        <el-button type="primary" @click="openCloneDialog"><el-icon><Download /></el-icon><span>{{ t('git.clone') }}</span></el-button>
      </div>
    </div>

    <LocalWorkspace v-if="desktop && selectedLocalId" :repo-id="selectedLocalId" />

    <!-- 克隆对话框 -->
    <el-dialog v-model="cloneDialog" :title="t('git.cloneTitle')" width="560px" :close-on-click-modal="false" :close-on-press-escape="!git.clone.running">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('git.cloneDesc') }}</p>
      <el-form label-position="top" @submit.prevent="startClone">
        <el-form-item :label="t('git.cloneProtocol')">
          <el-radio-group v-model="cloneForm.protocol">
            <el-radio value="https">{{ t('git.https') }}</el-radio>
            <el-radio value="ssh">{{ t('git.ssh') }}</el-radio>
          </el-radio-group>
        </el-form-item>
        <div class="gm-small gm-mono gm-break gm-mb-8">{{ cloneUrl }}</div>
        <el-form-item :label="t('git.branch')">
          <el-input v-model="cloneForm.branch" :placeholder="t('git.branchPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('git.parentDir')" required>
          <div class="gm-flex">
            <el-input v-model="cloneForm.parentDir" :placeholder="t('git.parentDirPlaceholder')" />
            <el-button @click="chooseParentDir"><el-icon><FolderOpened /></el-icon></el-button>
          </div>
        </el-form-item>
        <div v-if="targetPreview" class="gm-small gm-muted gm-mb-8">{{ t('git.targetPreview') }}：<span class="gm-mono gm-break" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ targetPreview }}</span></div>
        <el-alert v-if="cloneError" type="error" :title="cloneError" :closable="false" show-icon class="gm-mb-8" />
        <div v-if="git.clone.running || git.clone.text" class="gm-mb-12">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted">{{ git.clone.running ? t('git.cloning') : t('git.progressTitle') }}</span>
            <span class="gm-small gm-tertiary">{{ git.clone.percent }}%</span>
          </div>
          <el-progress :percentage="git.clone.percent" :stroke-width="8" :show-text="false" />
          <pre v-if="git.clone.text" class="gm-code-inline gm-mt-8" style="display: block; padding: 8px; max-height: 160px; overflow: auto; font-size: 12px; white-space: pre-wrap">{{ git.clone.text }}</pre>
        </div>
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button v-if="git.clone.running" type="danger" plain :loading="git.clone.canceling" @click="git.cancelClone()">{{ t('git.cloneCancel') }}</el-button>
          <el-button v-else @click="cloneDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="git.clone.running" native-type="submit">{{ t('git.cloneStart') }}</el-button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>
