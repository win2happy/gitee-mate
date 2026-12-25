<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Plus, Download, Edit, Delete, Upload, Link, Box, Warning, View } from '@element-plus/icons-vue'
import type { Release, ReleaseAsset, Repo, Tag } from '@/shared/types'
import { formatBytes, formatDateTime, formatRelative } from '@/shared/format'
import { invalidateCache } from '@/storage/cache'
import { GITEE_API_BASE } from '@/api/client'
import { createRelease, deleteRelease, deleteReleaseAsset, fetchRelease, fetchReleases, fetchTags, updateRelease, uploadReleaseAsset } from '@/api/gitee'
import { isRiskyFile } from '@/shared/redact'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useDownloadStore } from '@/stores/download'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { usePagedList } from '@/composables/usePagedList'
import { useFormDraft } from '@/composables/useFormDraft'
import { openExternalUrl } from '@/platform/files'
import MarkdownView from '@/components/common/MarkdownView.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import LoadMore from '@/components/common/LoadMore.vue'

const props = defineProps<{
  owner: string
  repoName: string
  repoInfo: Repo
  canWrite: boolean
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const downloads = useDownloadStore()
const ui = useUiStore()
const logStore = useLogStore()

const fullName = computed(() => `${props.owner}/${props.repoName}`)
const accountId = computed(() => accountStore.currentAccountId)

function ttlMs(): number {
  const minutes = accountStore.currentAccount?.cacheTtlMinutes ?? settingsStore.settings.cacheTtlMinutes
  return Math.max(0, Number(minutes) || 0) * 60 * 1000
}

const list = usePagedList<Release, { version: number }>({
  accountId: () => accountStore.currentAccountId,
  resource: 'releases',
  repoFullName: () => fullName.value,
  query: () => ({ version: 1 }),
  perPage: () => settingsStore.settings.pageSize,
  ttlMs,
  fetcher: async ({ accountId: accId, page, perPage }) => {
    const result = await fetchReleases(accId, props.owner, props.repoName, { page, perPage })
    return { items: result.items, hasMore: result.hasMore, total: result.total }
  },
  watchKey: () => JSON.stringify([accountStore.currentAccountId, props.owner, props.repoName, settingsStore.pageSize]),
})

async function refreshList(force = true) {
  if (accountId.value) {
    await invalidateCache(accountId.value, { resource: 'releases', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'release', repoFullName: fullName.value })
  }
  await list.refresh()
  if (force) ui.info(t('dashboard.synced'))
}

/* ---------------- 详情 ---------------- */
const detailVisible = ref(false)
const detail = ref<Release | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const assetUploading = ref(false)
const assetInput = ref<HTMLInputElement | null>(null)

async function openDetail(release: Release) {
  detail.value = release
  detailError.value = ''
  detailVisible.value = true
  detailLoading.value = true
  try {
    if (accountId.value) {
      const fresh = await fetchRelease(accountId.value, props.owner, props.repoName, release.id)
      detail.value = fresh
    }
  } catch (err) {
    detailError.value = toGiteeApiError(err).message
  } finally {
    detailLoading.value = false
  }
}

function assetDownloadUrl(release: Release, asset: ReleaseAsset): string {
  if (asset.id) {
    return `${GITEE_API_BASE}/repos/${encodeURIComponent(props.owner)}/${encodeURIComponent(props.repoName)}/releases/${release.id}/attach_files/${asset.id}/download`
  }
  return asset.browserDownloadUrl || ''
}

async function downloadAsset(release: Release, asset: ReleaseAsset) {
  const url = assetDownloadUrl(release, asset)
  if (!url) {
    ui.warn(t('release.assetEmpty'))
    return
  }
  await downloads.enqueue({
    url,
    fileName: asset.name,
    accountId: accountId.value,
    repoFullName: fullName.value,
    sourceType: 'release-asset',
    version: release.tagName,
    displayName: `${release.name || release.tagName} / ${asset.name}`,
    needsAuth: true,
  })
}

async function removeAsset(release: Release, asset: ReleaseAsset) {
  if (!accountId.value) return
  try {
    await ElMessageBox.confirm(t('release.deleteAssetConfirm', { name: asset.name }), t('release.deleteAsset'), {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
  } catch {
    return
  }
  try {
    await deleteReleaseAsset(accountId.value, props.owner, props.repoName, release.id, asset.id)
    ui.success(t('release.deleteAssetSuccess'))
    await invalidateCache(accountId.value, { resource: 'release', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'releases', repoFullName: fullName.value })
    detail.value = await fetchRelease(accountId.value, props.owner, props.repoName, release.id)
    await list.refresh()
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  }
}

function triggerAssetUpload() {
  assetInput.value?.click()
}

async function onAssetFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !detail.value || !accountId.value) return
  assetUploading.value = true
  try {
    await uploadReleaseAsset(accountId.value, props.owner, props.repoName, detail.value.id, file)
    ui.success(t('release.uploadSuccess'))
    await logStore.logOperation({
      module: 'repo',
      action: 'release.asset.upload',
      result: 'success',
      message: `上传 Release 附件 ${fullName.value}@${detail.value.tagName}：${file.name}（${formatBytes(file.size)}）`,
      accountId: accountId.value,
    })
    await invalidateCache(accountId.value, { resource: 'release', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'releases', repoFullName: fullName.value })
    detail.value = await fetchRelease(accountId.value, props.owner, props.repoName, detail.value.id)
    await list.refresh()
  } catch (err) {
    const apiError = toGiteeApiError(err)
    ui.error(`${t('release.uploadFailed')}：${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`)
  } finally {
    assetUploading.value = false
  }
}

/* ---------------- 新建 / 编辑 ---------------- */
const formDialog = ref(false)
const formMode = ref<'create' | 'edit'>('create')
const formSubmitting = ref(false)
const formError = ref('')
const tags = ref<Tag[]>([])
const editTargetId = ref<number | null>(null)
const form = reactive({
  tagName: '',
  name: '',
  body: '',
  prerelease: false,
  targetCommitish: '',
})
const releaseDraft = useFormDraft(() => `${accountId.value || 'guest'}:release:${fullName.value}:${formMode.value}${formMode.value === 'edit' && editTargetId.value !== null ? `:${editTargetId.value}` : ''}`, form)

async function loadTags() {
  if (!accountId.value) return
  try {
    const result = await fetchTags(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100 })
    tags.value = result.items
  } catch {
    tags.value = []
  }
}

function openCreate() {
  formMode.value = 'create'
  editTargetId.value = null
  form.tagName = ''
  form.name = ''
  form.body = ''
  form.prerelease = false
  form.targetCommitish = props.repoInfo.defaultBranch || 'master'
  formError.value = ''
  formDialog.value = true
  releaseDraft.markClean()
  if (releaseDraft.restore()) ui.info(t('common.draftRestored'))
  void loadTags()
}

function openEdit(release: Release) {
  formMode.value = 'edit'
  editTargetId.value = release.id
  form.tagName = release.tagName
  form.name = release.name
  form.body = release.body
  form.prerelease = release.prerelease
  form.targetCommitish = release.targetCommitish || props.repoInfo.defaultBranch || 'master'
  formError.value = ''
  formDialog.value = true
  releaseDraft.markClean()
  if (releaseDraft.restore()) ui.info(t('common.draftRestored'))
}

async function submitForm() {
  if (!accountId.value || formSubmitting.value) return
  formError.value = ''
  if (!form.tagName.trim()) {
    formError.value = t('release.tagRequired')
    return
  }
  if (!form.name.trim()) {
    formError.value = t('release.titleRequired')
    return
  }
  if (formMode.value === 'create' && !form.body.trim()) {
    formError.value = t('release.bodyRequired')
    return
  }
  formSubmitting.value = true
  try {
    if (formMode.value === 'create') {
      await createRelease(accountId.value, props.owner, props.repoName, {
        tagName: form.tagName.trim(),
        name: form.name.trim(),
        body: form.body,
        prerelease: form.prerelease,
        targetCommitish: form.targetCommitish.trim() || props.repoInfo.defaultBranch || 'master',
      })
      ui.success(t('release.createSuccess'))
      await logStore.logOperation({ module: 'repo', action: 'release.create', result: 'success', message: `创建 Release ${fullName.value}@${form.tagName.trim()}`, accountId: accountId.value })
    } else if (editTargetId.value !== null) {
      await updateRelease(accountId.value, props.owner, props.repoName, editTargetId.value, {
        tagName: form.tagName.trim(),
        name: form.name.trim(),
        body: form.body,
        prerelease: form.prerelease,
      })
      ui.success(t('release.updateSuccess'))
      await logStore.logOperation({ module: 'repo', action: 'release.update', result: 'success', message: `更新 Release ${fullName.value}@${form.tagName.trim()}`, accountId: accountId.value })
    }
    releaseDraft.clear()
    formDialog.value = false
    await invalidateCache(accountId.value, { resource: 'releases', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'release', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value })
    await list.refresh()
    if (detailVisible.value && detail.value) {
      detail.value = await fetchRelease(accountId.value, props.owner, props.repoName, detail.value.id).catch(() => detail.value)
    }
  } catch (err) {
    const apiError = toGiteeApiError(err)
    if (apiError.code === 'VALIDATION_ERROR' && /tag/i.test(apiError.message)) {
      formError.value = `${t('release.tagRequired')}：${apiError.message}`
    } else {
      formError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
    }
  } finally {
    formSubmitting.value = false
  }
}

/* ---------------- 删除 ---------------- */
const deleteDialog = ref(false)
const deleteTarget = ref<Release | null>(null)
const deleteTagAlso = ref(false)
const deleteSubmitting = ref(false)

function openDelete(release: Release) {
  deleteTarget.value = release
  deleteTagAlso.value = false
  deleteDialog.value = true
}

async function confirmDelete() {
  if (!accountId.value || !deleteTarget.value || deleteSubmitting.value) return
  const target = deleteTarget.value
  deleteSubmitting.value = true
  try {
    await deleteRelease(accountId.value, props.owner, props.repoName, target.id)
    ui.success(t('release.deleteSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'release.delete', result: 'success', message: `删除 Release ${fullName.value}@${target.tagName}`, accountId: accountId.value })
    deleteDialog.value = false
    if (detailVisible.value && detail.value?.id === target.id) detailVisible.value = false
    await invalidateCache(accountId.value, { resource: 'releases', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'release', repoFullName: fullName.value })
    await list.refresh()
    if (deleteTagAlso.value) {
      try {
        await ElMessageBox.confirm(t('release.deleteTagUnsupported'), t('release.deleteRelease'), {
          type: 'info',
          confirmButtonText: t('common.openInGitee'),
          cancelButtonText: t('common.close'),
        })
        void openExternalUrl(`https://gitee.com/${fullName.value}/releases`)
      } catch {
        // ignore
      }
    }
  } catch (err) {
    const apiError = toGiteeApiError(err)
    ui.error(`${t('common.operationFailed')}：${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`)
  } finally {
    deleteSubmitting.value = false
  }
}

function goToBranches() {
  void router.push({ path: route.path, query: { tab: 'branches' } })
}

function openGiteeRelease(release: Release) {
  void openExternalUrl(release.htmlUrl || `https://gitee.com/${fullName.value}/releases/tag/${encodeURIComponent(release.tagName)}`)
}

watch(
  () => [props.owner, props.repoName, accountStore.currentAccountId] as const,
  () => {
    detailVisible.value = false
    void loadTags()
  },
)

onMounted(() => {
  void loadTags()
})
</script>

<template>
  <div class="gm-flex-col" style="gap: 12px; min-width: 0">
    <div class="gm-card">
      <div class="gm-card-toolbar gm-card-title">
        <span>{{ t('release.listTitle') }}（{{ list.total.value ?? list.items.value.length }}）</span>
        <div class="gm-flex-wrap gm-flex">
          <el-button size="small" :loading="list.refreshing.value" @click="refreshList(false)"><el-icon><Refresh /></el-icon><span>{{ t('release.refresh') }}</span></el-button>
          <el-button v-if="canWrite" size="small" type="primary" @click="openCreate"><el-icon><Plus /></el-icon><span>{{ t('release.create') }}</span></el-button>
        </div>
      </div>
      <div class="gm-small gm-tertiary">{{ t('release.draftUnsupportedNote') }}<template v-if="!canWrite"> · {{ t('release.noPermissionWrite') }}</template></div>
    </div>

    <StateBlock
      :loading="list.loading.value"
      :error="!list.items.value.length ? list.error.value : ''"
      :error-code="!list.items.value.length ? list.errorCode.value : ''"
      :empty="!list.loading.value && !list.items.value.length"
      :empty-text="t('release.empty')"
      :empty-hint="t('release.emptyHint')"
      @retry="list.refresh()"
    >
      <template #empty>
        <el-button v-if="canWrite" type="primary" size="small" @click="openCreate">{{ t('release.create') }}</el-button>
      </template>
      <div class="gm-list">
        <div v-for="release in list.items.value" :key="release.id" class="gm-card" style="padding: 14px">
          <div class="gm-flex-between" style="align-items: flex-start">
            <div class="gm-grow" style="min-width: 0">
              <div class="gm-flex-wrap gm-flex" style="gap: 6px">
                <el-icon><Box /></el-icon>
                <span style="font-size: 16px; font-weight: 650; word-break: break-word">{{ release.name || release.tagName }}</span>
                <span class="gm-chip primary gm-mono">{{ release.tagName }}</span>
                <span v-if="release.prerelease" class="gm-chip warning">{{ t('release.prereleaseTag') }}</span>
                <span v-if="release.draft" class="gm-chip">{{ t('release.draftTag') }}</span>
              </div>
              <div class="gm-detail-meta gm-mt-8">
                <span>{{ release.author.login }}</span>
                <span>{{ t('release.createdAt') }} {{ formatRelative(release.createdAt, settingsStore.locale) }}</span>
                <span v-if="release.publishedAt">{{ t('release.publishedAt') }} {{ formatDateTime(release.publishedAt, settingsStore.locale) }}</span>
                <span>{{ t('release.assetCount', { count: release.assets.length }) }}</span>
                <span v-if="release.targetCommitish">{{ t('release.commitTarget') }}：<span class="gm-mono">{{ release.targetCommitish }}</span></span>
              </div>
            </div>
            <div class="gm-flex-wrap gm-flex">
              <el-button size="small" @click="openDetail(release)"><el-icon><View /></el-icon><span>{{ t('common.details') }}</span></el-button>
              <el-button v-if="canWrite" size="small" @click="openEdit(release)"><el-icon><Edit /></el-icon><span>{{ t('release.editRelease') }}</span></el-button>
              <el-button v-if="canWrite" size="small" type="danger" plain @click="openDelete(release)"><el-icon><Delete /></el-icon><span>{{ t('release.deleteRelease') }}</span></el-button>
              <el-button size="small" @click="openGiteeRelease(release)"><el-icon><Link /></el-icon></el-button>
            </div>
          </div>

          <div v-if="release.assets.length" class="gm-mt-12">
            <div class="gm-table-wrap">
              <table class="gm-table">
                <thead>
                  <tr>
                    <th>{{ t('release.assetName') }}</th>
                    <th style="width: 110px">{{ t('release.assetSize') }}</th>
                    <th style="width: 120px">{{ t('release.downloadCount') }}</th>
                    <th style="width: 120px">{{ t('common.actions') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="asset in release.assets" :key="asset.id">
                    <td>
                      <span class="gm-break">{{ asset.name }}</span>
                      <span v-if="isRiskyFile(asset.name)" class="gm-chip danger" style="margin-left: 4px">{{ t('release.executableWarning') }}</span>
                    </td>
                    <td>{{ formatBytes(asset.size) }}</td>
                    <td><span class="gm-small gm-tertiary">{{ asset.downloadCount !== undefined ? asset.downloadCount : t('release.noDownloadCount') }}</span></td>
                    <td>
                      <el-button size="small" type="primary" plain @click="downloadAsset(release, asset)"><el-icon><Download /></el-icon><span>{{ t('release.assetDownload') }}</span></el-button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
      <LoadMore :loading="list.loadingMore.value" :has-more="list.hasMore.value" @load="list.loadMore()" />
    </StateBlock>

    <!-- 详情 -->
    <el-dialog v-model="detailVisible" :title="detail ? `${t('release.detail')} · ${detail.name || detail.tagName}` : t('release.detail')" width="760px" top="5vh">
      <div v-if="detailLoading && !detail" class="gm-small gm-muted">{{ t('common.loading') }}</div>
      <div v-else-if="detailError" class="gm-alert-banner danger">{{ detailError }}</div>
      <template v-else-if="detail">
        <div class="gm-flex-wrap gm-flex gm-mb-12">
          <span class="gm-chip primary gm-mono">{{ detail.tagName }}</span>
          <span v-if="detail.prerelease" class="gm-chip warning">{{ t('release.prereleaseTag') }}</span>
          <span class="gm-small gm-muted">{{ detail.author.login }} · {{ formatDateTime(detail.createdAt, settingsStore.locale) }}</span>
          <span class="gm-grow" />
          <el-button size="small" @click="goToBranches">{{ t('release.goToTag') }}</el-button>
          <el-button size="small" @click="openGiteeRelease(detail)">{{ t('release.openInGitee') }}</el-button>
          <el-button v-if="canWrite" size="small" @click="openEdit(detail)">{{ t('release.edit') }}</el-button>
        </div>
        <div class="gm-card-title">{{ t('release.publishNote') }}</div>
        <div class="gm-card" style="box-shadow: none; margin-bottom: 12px">
          <MarkdownView :source="detail.body" :empty-text="t('release.noBody')" />
        </div>

        <div class="gm-card-title">
          <span>{{ t('release.assets') }}（{{ detail.assets.length }}）</span>
          <div class="gm-flex" v-if="canWrite">
            <input ref="assetInput" type="file" style="display: none" @change="onAssetFileChange" />
            <el-button size="small" type="primary" plain :loading="assetUploading" @click="triggerAssetUpload"><el-icon><Upload /></el-icon><span>{{ assetUploading ? t('release.assetUploading') : t('release.uploadAsset') }}</span></el-button>
          </div>
        </div>
        <div class="gm-small gm-tertiary gm-mb-8">{{ t('release.assetUploadHint') }} {{ t('release.uploadSizeHint') }}</div>
        <div v-if="!detail.assets.length" class="gm-empty" style="padding: 12px">{{ t('release.noAssets') }}</div>
        <div v-else class="gm-table-wrap">
          <table class="gm-table">
            <thead>
              <tr>
                <th>{{ t('release.assetName') }}</th>
                <th style="width: 100px">{{ t('release.assetSize') }}</th>
                <th style="width: 110px">{{ t('release.downloadCount') }}</th>
                <th style="width: 190px">{{ t('common.actions') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="asset in detail.assets" :key="asset.id">
                <td><span class="gm-break">{{ asset.name }}</span></td>
                <td>{{ formatBytes(asset.size) }}</td>
                <td><span class="gm-small gm-tertiary">{{ asset.downloadCount !== undefined ? asset.downloadCount : t('release.noDownloadCount') }}</span></td>
                <td>
                  <div class="gm-flex-wrap gm-flex" style="gap: 4px">
                    <el-button size="small" type="primary" plain @click="downloadAsset(detail, asset)"><el-icon><Download /></el-icon><span>{{ t('release.assetDownload') }}</span></el-button>
                    <el-button v-if="canWrite" size="small" text type="danger" @click="removeAsset(detail, asset)"><el-icon><Delete /></el-icon></el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </el-dialog>

    <!-- 新建 / 编辑 -->
    <el-dialog v-model="formDialog" :title="formMode === 'create' ? t('release.createTitle') : t('release.editTitle')" width="680px" :close-on-click-modal="false" top="6vh">
      <el-form label-position="top" @submit.prevent="submitForm">
        <div class="gm-form-grid">
          <el-form-item :label="t('release.tagName')" required>
            <el-select v-if="formMode === 'create'" v-model="form.tagName" filterable allow-create default-first-option style="width: 100%" :placeholder="t('release.tagNamePlaceholder')">
              <el-option v-for="tag in tags" :key="tag.name" :label="tag.name" :value="tag.name" />
            </el-select>
            <el-input v-else v-model="form.tagName" />
            <div class="gm-small gm-tertiary">{{ t('release.newTagHint') }}</div>
          </el-form-item>
          <el-form-item :label="t('release.name')" required><el-input v-model="form.name" :placeholder="t('release.name')" maxlength="120" /></el-form-item>
        </div>
        <el-form-item :label="t('release.body')" required>
          <el-input v-model="form.body" type="textarea" :rows="8" :placeholder="t('release.bodyPlaceholder')" />
          <div class="gm-small gm-tertiary">{{ t('release.releaseNoteHint') }}</div>
        </el-form-item>
        <div class="gm-form-grid">
          <el-form-item v-if="formMode === 'create'" :label="t('release.targetCommitish')">
            <el-input v-model="form.targetCommitish" :placeholder="repoInfo.defaultBranch" />
            <div class="gm-small gm-tertiary">{{ t('release.targetHint') }}</div>
          </el-form-item>
          <el-form-item :label="t('release.prerelease')">
            <el-switch v-model="form.prerelease" />
            <div class="gm-small gm-tertiary">{{ t('release.draftUnsupportedNote') }}</div>
          </el-form-item>
        </div>
        <el-alert v-if="formError" type="error" :title="formError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="formDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="formSubmitting" native-type="submit">{{ formMode === 'create' ? t('release.create') : t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 删除确认 -->
    <el-dialog v-model="deleteDialog" :title="t('release.deleteTitle')" width="480px">
      <p v-if="deleteTarget" style="margin-top: 0"><strong>{{ deleteTarget.name || deleteTarget.tagName }}</strong></p>
      <el-alert type="warning" :closable="false" show-icon :title="t('release.deleteConfirm', { name: deleteTarget?.name || deleteTarget?.tagName || '' })" />
      <el-checkbox v-model="deleteTagAlso" class="gm-mt-12">{{ t('release.deleteTagAlso') }}</el-checkbox>
      <div class="gm-small gm-tertiary">{{ t('release.deleteTagUnsupported') }}</div>
      <template #footer>
        <el-button @click="deleteDialog = false">{{ t('common.cancel') }}</el-button>
        <el-button type="danger" :loading="deleteSubmitting" @click="confirmDelete">{{ t('common.delete') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
</style>
