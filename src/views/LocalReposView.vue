<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Connection, Plus, FolderOpened, Refresh, Link, Delete, Download, Monitor } from '@element-plus/icons-vue'
import type { Repo } from '@/shared/types'
import { fetchUserRepos } from '@/api/gitee'
import { useLocalGitStore, repoNameFromUrl } from '@/stores/localGit'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { chooseDirectory, openLocalPath } from '@/platform/git'
import { desktopBridge, isDesktop } from '@/platform/types'
import LocalWorkspace from '@/components/git/LocalWorkspace.vue'
import StateBlock from '@/components/common/StateBlock.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const git = useLocalGitStore()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()

const desktop = isDesktop()
const linking = ref(false)
const cloneDialog = ref(false)
const repoOptions = ref<Repo[]>([])
const reposLoading = ref(false)
const cloneForm = reactive({
  repoFullName: '',
  url: '',
  protocol: 'https' as 'https' | 'ssh',
  branch: '',
  parentDir: '',
})
const cloneError = ref('')
const cloneResult = ref('')

const selectedId = computed({
  get: () => git.selectedId,
  set: (value: string) => {
    git.selectedId = value
  },
})

const repoName = computed(() => {
  if (!cloneForm.url.trim()) return ''
  return repoNameFromUrl(cloneForm.url)
})

const targetPreview = computed(() => {
  if (!cloneForm.parentDir || !repoName.value) return ''
  const sep = cloneForm.parentDir.includes('\\') ? '\\' : '/'
  return `${cloneForm.parentDir.replace(/[\\/]+$/, '')}${sep}${repoName.value}`
})

function repoWorkspace(id: string) {
  return git.workspaces[id]
}

async function selectRepo(id: string) {
  selectedId.value = id
  await git.select(id)
  if (route.query.id !== id) void router.replace({ path: '/local-repos', query: { id } })
}

async function chooseParentDir() {
  const dir = await chooseDirectory(t('git.parentDir'))
  if (dir) cloneForm.parentDir = dir
}

async function chooseRepoDirAndLink() {
  if (!desktop) {
    ui.warn(t('git.desktopRequired'))
    return
  }
  const dir = await chooseDirectory(t('git.chooseRepoDir'))
  if (!dir) return
  linking.value = true
  try {
    const repo = await git.linkExisting(dir)
    ui.success(t('git.linkSuccess'))
    await selectRepo(repo.id)
  } catch (error) {
    ui.error(error instanceof Error ? error.message : t('git.linkFailed'))
  } finally {
    linking.value = false
  }
}

async function loadRepoOptions() {
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  reposLoading.value = true
  try {
    const result = await fetchUserRepos(accountId, { page: 1, perPage: 100, sort: 'updated', direction: 'desc' })
    repoOptions.value = result.items
  } catch {
    repoOptions.value = []
  } finally {
    reposLoading.value = false
  }
}

async function openCloneDialog() {
  cloneForm.repoFullName = ''
  cloneForm.url = ''
  cloneForm.protocol = 'https'
  cloneForm.branch = ''
  cloneForm.parentDir = settingsStore.settings.downloadDir || ''
  cloneError.value = ''
  cloneResult.value = ''
  git.clone.text = ''
  git.clone.percent = 0
  cloneDialog.value = true
  await loadRepoOptions()
}

function applyRepoSelection(fullName: string) {
  const repo = repoOptions.value.find((r) => r.fullName === fullName)
  if (!repo) {
    cloneForm.url = ''
    return
  }
  cloneForm.url = cloneForm.protocol === 'ssh' ? repo.sshUrl || `git@gitee.com:${repo.fullName}.git` : repo.cloneUrl || `https://gitee.com/${repo.fullName}.git`
  if (repo.defaultBranch && !cloneForm.branch) cloneForm.branch = ''
}

function onProtocolChange() {
  if (cloneForm.repoFullName) applyRepoSelection(cloneForm.repoFullName)
  else if (cloneForm.url.trim()) {
    const clean = cloneForm.url.trim()
    if (cloneForm.protocol === 'ssh') {
      const m = clean.match(/gitee\.com[:/](.+?)(?:\.git)?$/)
      if (m) cloneForm.url = `git@gitee.com:${m[1]}.git`
    } else {
      const m = clean.match(/gitee\.com[:/](.+?)(?:\.git)?$/)
      if (m) cloneForm.url = `https://gitee.com/${m[1]}.git`
    }
  }
}

async function startClone() {
  cloneError.value = ''
  cloneResult.value = ''
  if (!cloneForm.url.trim()) {
    cloneError.value = t('git.cloneNeedUrl')
    return
  }
  if (!cloneForm.parentDir.trim()) {
    cloneError.value = t('git.cloneNeedPath')
    return
  }
  try {
    const repo = await git.cloneRepo({
      url: cloneForm.url.trim(),
      parentDir: cloneForm.parentDir.trim(),
      repoFullName: cloneForm.repoFullName || undefined,
      accountId: accountStore.currentAccountId || undefined,
      branch: cloneForm.branch.trim() || undefined,
      useSsh: cloneForm.protocol === 'ssh',
    })
    cloneDialog.value = false
    ui.success(t('git.cloneSuccess'))
    await selectRepo(repo.id)
    void git.refreshAllStatuses()
  } catch (error) {
    cloneError.value = error instanceof Error ? error.message : t('git.cloneFailed')
  }
}

async function cancelClone() {
  await git.cancelClone()
}

async function openFolder(path: string) {
  try {
    await openLocalPath(path)
  } catch (error) {
    ui.error(error instanceof Error ? error.message : t('git.openFolderFailed'))
  }
}

async function unlink(repo: { id: string }) {
  await git.unlink(repo.id)
  if (git.selectedId && route.query.id !== git.selectedId) void router.replace({ path: '/local-repos', query: { id: git.selectedId } })
}

async function refreshAll() {
  await git.checkEnv()
  await git.refreshAllStatuses()
  ui.success(t('dashboard.synced'))
}

watch(
  () => route.query.id,
  (id) => {
    const value = String(id ?? '')
    if (value && git.localRepos.some((r) => r.id === value) && value !== git.selectedId) {
      selectedId.value = value
      if (desktop) void git.select(value)
    }
  },
  { immediate: true },
)

onMounted(async () => {
  if (route.query.id) return
  if (git.selectedId && desktop) await git.select(git.selectedId)
  if (desktop) void git.refreshAllStatuses()
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('git.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('git.subtitle') }}</p>
      </div>
      <div class="gm-page-actions">
        <el-button :loading="git.envLoading" @click="refreshAll"><el-icon><Refresh /></el-icon><span>{{ t('git.refreshAll') }}</span></el-button>
        <el-button :loading="linking" :disabled="!desktop" @click="chooseRepoDirAndLink"><el-icon><Link /></el-icon><span>{{ t('git.linkExisting') }}</span></el-button>
        <el-button type="primary" :disabled="!desktop" @click="openCloneDialog"><el-icon><Download /></el-icon><span>{{ t('git.clone') }}</span></el-button>
      </div>
    </div>

    <el-alert v-if="!desktop" type="info" :closable="false" show-icon :title="t('git.localOnlyNotice')" :description="t('git.envHint')" />

    <div class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('git.envTitle') }}</span>
        <div class="gm-flex-wrap gm-flex">
          <span class="gm-chip" :class="git.env?.gitInstalled ? 'success' : 'danger'">{{ git.env?.gitInstalled ? `${t('git.gitInstalled')} ${git.env?.gitVersion || ''}` : t('git.gitNotInstalled') }}</span>
          <span class="gm-chip" :class="git.env?.sshInstalled ? 'success' : 'info'">{{ git.env?.sshVersion || t('git.sshNotInstalled') }}</span>
          <span v-if="!desktop" class="gm-chip warning"><el-icon><Monitor /></el-icon>{{ t('common.desktopOnly') }}</span>
        </div>
      </div>
      <div class="gm-flex-wrap gm-flex">
        <span v-for="repo in git.localRepos" :key="repo.id" class="gm-chip primary">{{ repo.repoFullName }}</span>
        <span v-if="!git.localRepos.length" class="gm-small gm-muted">{{ t('git.emptyHint') }}</span>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('git.envHint') }}</div>
    </div>

    <div class="gm-local-grid">
      <div class="gm-card" style="min-width: 0">
        <div class="gm-card-title">
          <span>{{ t('git.localRepos') }}（{{ git.localRepos.length }}）</span>
          <el-button size="small" type="primary" :disabled="!desktop" @click="openCloneDialog"><el-icon><Plus /></el-icon><span>{{ t('git.clone') }}</span></el-button>
        </div>
        <StateBlock :empty="!git.localRepos.length" :empty-text="t('git.empty')" :empty-hint="t('git.emptyHint')">
          <template #empty>
            <div class="gm-flex-wrap gm-flex" style="justify-content: center">
              <el-button v-if="desktop" type="primary" @click="openCloneDialog">{{ t('git.clone') }}</el-button>
              <el-button v-if="desktop" :loading="linking" @click="chooseRepoDirAndLink">{{ t('git.linkExisting') }}</el-button>
            </div>
          </template>
          <div class="gm-flex-col" style="gap: 8px">
            <div
              v-for="repo in git.localRepos"
              :key="repo.id"
              class="gm-list-row clickable"
              :class="{ active: repo.id === selectedId }"
              role="button"
              tabindex="0"
              @click="selectRepo(repo.id)"
              @keydown.enter="selectRepo(repo.id)"
            >
              <div class="gm-grow" style="min-width: 0">
                <div class="gm-flex-wrap gm-flex" style="gap: 4px 6px">
                  <span style="font-weight: 600">{{ repo.repoFullName }}</span>
                  <span v-if="repoWorkspace(repo.id)?.status?.branch" class="gm-chip primary">{{ repoWorkspace(repo.id)?.status?.branch }}</span>
                  <span v-if="repoWorkspace(repo.id)?.status?.dirty" class="gm-chip warning">{{ t('git.statusDirty') }}</span>
                  <span v-if="(repoWorkspace(repo.id)?.status?.ahead ?? 0) > 0" class="gm-chip info">↑{{ repoWorkspace(repo.id)?.status?.ahead }}</span>
                  <span v-if="(repoWorkspace(repo.id)?.status?.behind ?? 0) > 0" class="gm-chip info">↓{{ repoWorkspace(repo.id)?.status?.behind }}</span>
                </div>
                <div class="gm-small gm-tertiary gm-ellipsis gm-mt-8" :class="{ 'gm-private': settingsStore.settings.privacyMode }" :title="repo.localPath">{{ repo.localPath }}</div>
                <div class="gm-small gm-tertiary">{{ t('git.lastOpened') }}：{{ repo.lastOpenedAt || repo.linkedAt }}</div>
              </div>
              <div class="gm-flex-col" style="gap: 4px">
                <el-button size="small" text @click.stop="openFolder(repo.localPath)"><el-icon><FolderOpened /></el-icon></el-button>
                <el-button size="small" text type="danger" @click.stop="unlink(repo)"><el-icon><Delete /></el-icon></el-button>
              </div>
            </div>
          </div>
        </StateBlock>
      </div>

      <div style="min-width: 0">
        <LocalWorkspace v-if="selectedId" :repo-id="selectedId" />
        <div v-else class="gm-card">
          <div class="gm-empty">
            <el-icon class="gm-empty-icon"><Connection /></el-icon>
            <p>{{ t('git.selectLocalRepoHint') }}</p>
            <div class="gm-flex-wrap gm-flex" style="justify-content: center">
              <el-button v-if="desktop" type="primary" @click="openCloneDialog">{{ t('git.clone') }}</el-button>
              <el-button v-if="desktop" :loading="linking" @click="chooseRepoDirAndLink">{{ t('git.linkExisting') }}</el-button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 克隆对话框 -->
    <el-dialog v-model="cloneDialog" :title="t('git.cloneTitle')" width="620px" :close-on-click-modal="false" :close-on-press-escape="!git.clone.running">
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('git.cloneDesc') }}</p>
      <el-form label-position="top" @submit.prevent="startClone">
        <div class="gm-form-grid">
          <el-form-item :label="t('git.cloneRepoSelect')">
            <el-select v-model="cloneForm.repoFullName" filterable clearable :loading="reposLoading" :placeholder="t('git.cloneRepoSelectPlaceholder')" style="width: 100%" @change="applyRepoSelection">
              <el-option v-for="repo in repoOptions" :key="repo.fullName" :label="repo.fullName" :value="repo.fullName" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('git.cloneProtocol')">
            <el-radio-group v-model="cloneForm.protocol" @change="onProtocolChange">
              <el-radio value="https">{{ t('git.https') }}</el-radio>
              <el-radio value="ssh">{{ t('git.ssh') }}</el-radio>
            </el-radio-group>
          </el-form-item>
        </div>
        <el-form-item :label="t('git.repoUrl')" required>
          <el-input v-model="cloneForm.url" :placeholder="t('git.repoUrlPlaceholder')" />
        </el-form-item>
        <div class="gm-form-grid">
          <el-form-item :label="`${t('git.branch')}`">
            <el-input v-model="cloneForm.branch" :placeholder="t('git.branchPlaceholder')" />
          </el-form-item>
          <el-form-item :label="`${t('git.parentDir')}`" required>
            <div class="gm-flex">
              <el-input v-model="cloneForm.parentDir" :placeholder="t('git.parentDirPlaceholder')" />
              <el-button @click="chooseParentDir"><el-icon><FolderOpened /></el-icon></el-button>
            </div>
          </el-form-item>
        </div>
        <div v-if="targetPreview" class="gm-small gm-muted gm-mb-8">
          {{ t('git.targetPreview') }}：<span class="gm-mono gm-break" :class="{ 'gm-private': settingsStore.settings.privacyMode }">{{ targetPreview }}</span>
        </div>
        <el-alert v-if="cloneError" type="error" :title="cloneError" :closable="false" show-icon class="gm-mb-8" />

        <div v-if="git.clone.running || git.clone.text" class="gm-mb-12">
          <div class="gm-flex-between gm-mb-8">
            <span class="gm-small gm-muted">{{ git.clone.running ? t('git.cloning') : t('git.progressTitle') }}</span>
            <span class="gm-small gm-tertiary">{{ git.clone.percent }}%</span>
          </div>
          <el-progress :percentage="git.clone.percent" :stroke-width="8" :show-text="false" />
          <pre v-if="git.clone.text" class="gm-code-inline gm-mt-8" style="display: block; padding: 8px; max-height: 180px; overflow: auto; font-size: 12px; white-space: pre-wrap">{{ git.clone.text }}</pre>
        </div>

        <div class="gm-flex-wrap gm-flex" style="justify-content: flex-end">
          <el-button v-if="git.clone.running" type="danger" plain :loading="git.clone.canceling" @click="cancelClone">{{ t('git.cloneCancel') }}</el-button>
          <el-button v-else @click="cloneDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="git.clone.running" native-type="submit">{{ t('git.cloneStart') }}</el-button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-local-grid {
  display: grid;
  grid-template-columns: minmax(280px, 0.9fr) minmax(0, 1.6fr);
  gap: 16px;
  align-items: start;
}
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
@media (max-width: 900px) {
  .gm-local-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
