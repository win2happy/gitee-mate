<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Refresh, Plus, View, Delete, Lock, Unlock, PriceTag as TagIcon, Connection, Link } from '@element-plus/icons-vue'
import type { Branch, Repo, Tag } from '@/shared/types'
import { formatRelative, shortSha } from '@/shared/format'
import { createBranch, createTag, fetchBranches, fetchTags, removeBranchProtection, setBranchProtection } from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { openExternalUrl } from '@/platform/files'
import StateBlock from '@/components/common/StateBlock.vue'
import LoadMore from '@/components/common/LoadMore.vue'

const props = defineProps<{
  owner: string
  repoName: string
  repoInfo: Repo
  canWrite: boolean
  canAdmin: boolean
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const ui = useUiStore()
const logStore = useLogStore()

const fullName = computed(() => `${props.owner}/${props.repoName}`)

const branches = ref<Branch[]>([])
const branchPage = ref(1)
const branchHasMore = ref(false)
const branchLoading = ref(false)
const branchLoadingMore = ref(false)
const branchError = ref('')
const branchErrorCode = ref('')
const branchFilter = ref('')

const tags = ref<Tag[]>([])
const tagPage = ref(1)
const tagHasMore = ref(false)
const tagLoading = ref(false)
const tagLoadingMore = ref(false)
const tagError = ref('')
const tagFilter = ref('')

const busyBranch = ref('')

const filteredBranches = computed(() => {
  const q = branchFilter.value.trim().toLowerCase()
  return q ? branches.value.filter((b) => b.name.toLowerCase().includes(q)) : branches.value
})
const filteredTags = computed(() => {
  const q = tagFilter.value.trim().toLowerCase()
  return q ? tags.value.filter((tag) => tag.name.toLowerCase().includes(q)) : tags.value
})

async function loadBranches(reset = true) {
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  if (reset) {
    branchLoading.value = true
    branchError.value = ''
    branchErrorCode.value = ''
    branchPage.value = 1
  } else {
    branchLoadingMore.value = true
  }
  try {
    const result = await fetchBranches(accountId, props.owner, props.repoName, {
      page: reset ? 1 : branchPage.value + 1,
      perPage: 50,
      defaultBranch: props.repoInfo.defaultBranch,
    })
    if (reset) {
      branches.value = result.items
    } else {
      branches.value = [...branches.value, ...result.items]
      branchPage.value += 1
    }
    branchHasMore.value = result.hasMore
  } catch (err) {
    if (reset) {
      const apiError = toGiteeApiError(err)
      branchError.value = apiError.message
      branchErrorCode.value = apiError.code
      branches.value = []
    } else {
      ui.error(toGiteeApiError(err).message)
    }
  } finally {
    branchLoading.value = false
    branchLoadingMore.value = false
  }
}

async function loadTags(reset = true) {
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  if (reset) {
    tagLoading.value = true
    tagError.value = ''
    tagPage.value = 1
  } else {
    tagLoadingMore.value = true
  }
  try {
    const result = await fetchTags(accountId, props.owner, props.repoName, { page: reset ? 1 : tagPage.value + 1, perPage: 50 })
    if (reset) tags.value = result.items
    else {
      tags.value = [...tags.value, ...result.items]
      tagPage.value += 1
    }
    tagHasMore.value = result.hasMore
  } catch (err) {
    if (reset) {
      tagError.value = toGiteeApiError(err).message
      tags.value = []
    } else ui.error(toGiteeApiError(err).message)
  } finally {
    tagLoading.value = false
    tagLoadingMore.value = false
  }
}

function viewCodeAt(refName: string) {
  void router.push({ path: route.path, query: { tab: 'code', ref: refName === props.repoInfo.defaultBranch ? undefined : refName } })
}

async function toggleProtection(branch: Branch, event: Event) {
  event.stopPropagation()
  const accountId = accountStore.currentAccountId
  if (!accountId) return
  if (!props.canAdmin) {
    ui.warn(t('common.noPermission'))
    return
  }
  const action = branch.protected ? 'unprotect' : 'protect'
  try {
    await ElMessageBox.confirm(
      branch.protected ? `${t('branchTab.unprotect')}：${branch.name}？` : `${t('branchTab.protect')}：${branch.name}？`,
      t('branchTab.protectionRules'),
      { type: 'warning', confirmButtonText: t('common.confirm'), cancelButtonText: t('common.cancel') },
    )
  } catch {
    return
  }
  busyBranch.value = branch.name
  try {
    if (branch.protected) await removeBranchProtection(accountId, props.owner, props.repoName, branch.name)
    else await setBranchProtection(accountId, props.owner, props.repoName, branch.name)
    ui.success(branch.protected ? t('branchTab.unprotectSuccess') : t('branchTab.protectSuccess'))
    await logStore.logOperation({
      module: 'repo',
      action: branch.protected ? 'branch.unprotect' : 'branch.protect',
      result: 'success',
      message: `${branch.protected ? '取消保护' : '设置保护'}分支 ${fullName.value}@${branch.name}`,
      accountId,
    })
    await loadBranches(true)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    ui.error(`${t(`error.${apiError.code}`)}${apiError.message ? `：${apiError.message}` : ''}`)
  } finally {
    busyBranch.value = ''
  }
}

async function fallbackDeleteBranch(branch: Branch) {
  try {
    await ElMessageBox.confirm(t('branchTab.deleteBranchUnsupported'), `${t('branchTab.deleteBranch')}：${branch.name}`, {
      type: 'info',
      confirmButtonText: t('common.openInGitee'),
      cancelButtonText: t('common.close'),
    })
    void openExternalUrl(`https://gitee.com/${fullName.value}/branches`)
  } catch {
    // close
  }
}

async function fallbackDeleteTag(tag: Tag) {
  try {
    await ElMessageBox.confirm(t('branchTab.tagDeleteUnsupported'), `${t('common.delete')} ${tag.name}`, {
      type: 'info',
      confirmButtonText: t('common.openInGitee'),
      cancelButtonText: t('common.close'),
    })
    void openExternalUrl(`https://gitee.com/${fullName.value}/tags`)
  } catch {
    // close
  }
}

/* 新建分支 */
const branchDialog = ref(false)
const branchForm = reactive({ base: '', name: '' })
const branchSubmitting = ref(false)
const branchDialogError = ref('')

function openCreateBranch() {
  branchForm.base = props.repoInfo.defaultBranch || branches.value[0]?.name || 'master'
  branchForm.name = ''
  branchDialogError.value = ''
  branchDialog.value = true
}

async function submitBranch() {
  const accountId = accountStore.currentAccountId
  if (!accountId || branchSubmitting.value) return
  branchDialogError.value = ''
  const name = branchForm.name.trim()
  if (!name) {
    branchDialogError.value = t('git.branchNameRequired')
    return
  }
  branchSubmitting.value = true
  try {
    await createBranch(accountId, props.owner, props.repoName, { refs: branchForm.base.trim() || props.repoInfo.defaultBranch, branchName: name })
    ui.success(t('branchTab.createSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'branch.create', result: 'success', message: `创建分支 ${fullName.value}@${name}`, accountId })
    branchDialog.value = false
    await loadBranches(true)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    branchDialogError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    branchSubmitting.value = false
  }
}

/* 新建标签 */
const tagDialog = ref(false)
const tagForm = reactive({ name: '', base: '', message: '' })
const tagSubmitting = ref(false)
const tagDialogError = ref('')

function openCreateTag() {
  tagForm.name = ''
  tagForm.base = props.repoInfo.defaultBranch || branches.value[0]?.name || 'master'
  tagForm.message = ''
  tagDialogError.value = ''
  tagDialog.value = true
}

async function submitTag() {
  const accountId = accountStore.currentAccountId
  if (!accountId || tagSubmitting.value) return
  tagDialogError.value = ''
  if (!tagForm.name.trim()) {
    tagDialogError.value = t('release.tagRequired')
    return
  }
  if (!tagForm.base.trim()) {
    tagDialogError.value = t('branchTab.tagBasePlaceholder')
    return
  }
  tagSubmitting.value = true
  try {
    await createTag(accountId, props.owner, props.repoName, { refs: tagForm.base.trim(), tagName: tagForm.name.trim(), message: tagForm.message.trim() || undefined })
    ui.success(t('branchTab.tagCreateSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'tag.create', result: 'success', message: `创建标签 ${fullName.value}@${tagForm.name.trim()}`, accountId })
    tagDialog.value = false
    await loadTags(true)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    tagDialogError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
  } finally {
    tagSubmitting.value = false
  }
}

function reloadAll() {
  void loadBranches(true)
  void loadTags(true)
}

watch(
  () => [props.owner, props.repoName, accountStore.currentAccountId],
  () => reloadAll(),
)

onMounted(reloadAll)
</script>

<template>
  <div class="gm-flex-col" style="gap: 14px; min-width: 0">
    <!-- 分支 -->
    <div class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('branchTab.branches') }}（{{ branches.length }}）</span>
        <div class="gm-flex-wrap gm-flex">
          <el-input v-model="branchFilter" :placeholder="t('branchTab.searchBranch')" clearable size="small" style="width: 180px" />
          <el-button size="small" :loading="branchLoading" @click="loadBranches(true)"><el-icon><Refresh /></el-icon></el-button>
          <el-button v-if="canWrite" size="small" type="primary" @click="openCreateBranch"><el-icon><Plus /></el-icon><span>{{ t('branchTab.createBranch') }}</span></el-button>
        </div>
      </div>
      <div class="gm-small gm-tertiary gm-mb-8">{{ t('branchTab.branchListNote') }} {{ t('branchTab.deleteBranchNote') }}</div>
      <StateBlock :loading="branchLoading && !branches.length" :error="!branches.length ? branchError : ''" :error-code="branchErrorCode" :empty="!branchLoading && !branchError && !branches.length" :empty-text="t('branchTab.noBranches')" @retry="loadBranches(true)">
        <div v-if="!filteredBranches.length" class="gm-empty">{{ t('branchTab.noBranches') }}</div>
        <div v-else class="gm-table-wrap">
          <table class="gm-table gm-table-mobile-card">
            <thead>
              <tr>
                <th>{{ t('branchTab.branchName') }}</th>
                <th>{{ t('branchTab.latestCommit') }}</th>
                <th style="width: 170px">{{ t('branchTab.actions') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="branch in filteredBranches" :key="branch.name">
                <td data-label="Branch">
                  <div class="gm-flex-wrap gm-flex" style="gap: 4px">
                    <el-icon><Connection /></el-icon>
                    <button class="gm-link-btn gm-mono" style="font-weight: 600; word-break: break-all" @click="viewCodeAt(branch.name)">{{ branch.name }}</button>
                    <span v-if="branch.default" class="gm-chip primary">{{ t('branchTab.default') }}</span>
                    <span v-if="branch.protected" class="gm-chip warning"><el-icon><Lock /></el-icon>{{ t('branchTab.protected') }}</span>
                  </div>
                </td>
                <td data-label="Latest commit">
                  <div class="gm-ellipsis" style="max-width: 420px">{{ branch.commitMessage || t('common.noData') }}</div>
                  <div class="gm-small gm-muted gm-mt-8">
                    <span v-if="branch.authorName">{{ branch.authorName }} · </span>
                    <span v-if="branch.commitDate">{{ formatRelative(branch.commitDate, settingsStore.locale) }} · </span>
                    <span class="gm-mono">{{ shortSha(branch.commitSha) }}</span>
                  </div>
                </td>
                <td data-label="Actions">
                  <div class="gm-flex-wrap gm-flex" style="gap: 4px">
                    <el-button size="small" text @click="viewCodeAt(branch.name)"><el-icon><View /></el-icon><span>{{ t('branchTab.viewCode') }}</span></el-button>
                    <el-button v-if="canAdmin" size="small" text :loading="busyBranch === branch.name" @click="toggleProtection(branch, $event)">
                      <el-icon><component :is="branch.protected ? Unlock : Lock" /></el-icon>
                      <span>{{ branch.protected ? t('branchTab.unprotect') : t('branchTab.protect') }}</span>
                    </el-button>
                    <el-button size="small" text type="danger" @click="fallbackDeleteBranch(branch)"><el-icon><Delete /></el-icon><span>{{ t('branchTab.deleteBranch') }}</span></el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <LoadMore :loading="branchLoadingMore" :has-more="branchHasMore" @load="loadBranches(false)" />
      </StateBlock>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('branchTab.protectionReadNote') }}</div>
    </div>

    <!-- 标签 -->
    <div class="gm-card">
      <div class="gm-card-title">
        <span>{{ t('branchTab.tags') }}（{{ tags.length }}）</span>
        <div class="gm-flex-wrap gm-flex">
          <el-input v-model="tagFilter" :placeholder="t('branchTab.searchTag')" clearable size="small" style="width: 180px" />
          <el-button size="small" :loading="tagLoading" @click="loadTags(true)"><el-icon><Refresh /></el-icon></el-button>
          <el-button v-if="canWrite" size="small" type="primary" @click="openCreateTag"><el-icon><Plus /></el-icon><span>{{ t('branchTab.createTag') }}</span></el-button>
        </div>
      </div>
      <div class="gm-small gm-tertiary gm-mb-8">{{ t('branchTab.tagDeleteNote') }}</div>
      <StateBlock :loading="tagLoading && !tags.length" :error="!tags.length ? tagError : ''" :empty="!tagLoading && !tagError && !tags.length" :empty-text="t('branchTab.noTags')" @retry="loadTags(true)">
        <div v-if="!filteredTags.length" class="gm-empty">{{ t('branchTab.noTags') }}</div>
        <div v-else class="gm-table-wrap">
          <table class="gm-table gm-table-mobile-card">
            <thead>
              <tr>
                <th>{{ t('branchTab.tagName') }}</th>
                <th>{{ t('branchTab.tagCommit') }}</th>
                <th style="width: 170px">{{ t('branchTab.actions') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="tag in filteredTags" :key="tag.name">
                <td data-label="Tag">
                  <div class="gm-flex-wrap gm-flex" style="gap: 4px">
                    <el-icon><TagIcon /></el-icon>
                    <button class="gm-link-btn gm-mono" style="font-weight: 600" @click="viewCodeAt(tag.name)">{{ tag.name }}</button>
                  </div>
                </td>
                <td data-label="Commit">
                  <div class="gm-mono gm-small">{{ shortSha(tag.commitSha) }}</div>
                  <div class="gm-small gm-muted gm-mt-8">{{ tag.message || tag.createdAt || t('common.noData') }}</div>
                </td>
                <td data-label="Actions">
                  <div class="gm-flex-wrap gm-flex" style="gap: 4px">
                    <el-button size="small" text @click="viewCodeAt(tag.name)"><el-icon><View /></el-icon><span>{{ t('branchTab.viewCode') }}</span></el-button>
                    <el-button size="small" text @click="openExternalUrl(tag.htmlUrl || `https://gitee.com/${fullName}/tree/${encodeURIComponent(tag.name)}`)"><el-icon><Link /></el-icon><span>{{ t('branchTab.openTagInGitee') }}</span></el-button>
                    <el-button size="small" text type="danger" @click="fallbackDeleteTag(tag)"><el-icon><Delete /></el-icon><span>{{ t('common.delete') }}</span></el-button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <LoadMore :loading="tagLoadingMore" :has-more="tagHasMore" @load="loadTags(false)" />
      </StateBlock>
    </div>

    <!-- 新建分支 -->
    <el-dialog v-model="branchDialog" :title="t('branchTab.createBranchTitle')" width="480px" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="submitBranch">
        <el-form-item :label="t('branchTab.branchBase')" required>
          <el-select v-model="branchForm.base" filterable allow-create default-first-option style="width: 100%" :placeholder="t('branchTab.branchBasePlaceholder')">
            <el-option v-for="b in branches" :key="b.name" :label="b.name" :value="b.name" />
            <el-option v-for="tag in tags" :key="'t-' + tag.name" :label="tag.name" :value="tag.name" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('branchTab.newBranchName')" required>
          <el-input v-model="branchForm.name" :placeholder="t('branchTab.branchNamePlaceholder')" maxlength="120" />
        </el-form-item>
        <el-alert v-if="branchDialogError" type="error" :title="branchDialogError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="branchDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="branchSubmitting" native-type="submit">{{ t('common.create') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 新建标签 -->
    <el-dialog v-model="tagDialog" :title="t('branchTab.createTagTitle')" width="480px" :close-on-click-modal="false">
      <el-form label-position="top" @submit.prevent="submitTag">
        <el-form-item :label="t('branchTab.tagName')" required>
          <el-input v-model="tagForm.name" placeholder="v1.0.0" maxlength="80" />
        </el-form-item>
        <el-form-item :label="t('branchTab.tagCommit')" required>
          <el-select v-model="tagForm.base" filterable allow-create default-first-option style="width: 100%" :placeholder="t('branchTab.tagBasePlaceholder')">
            <el-option v-for="b in branches" :key="b.name" :label="b.name" :value="b.name" />
            <el-option v-for="tag in tags" :key="'t-' + tag.name" :label="tag.name" :value="tag.name" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('branchTab.tagMessage')">
          <el-input v-model="tagForm.message" :placeholder="t('branchTab.tagMessagePlaceholder')" />
        </el-form-item>
        <el-alert v-if="tagDialogError" type="error" :title="tagDialogError" :closable="false" show-icon class="gm-mb-8" />
        <div class="gm-flex" style="justify-content: flex-end">
          <el-button @click="tagDialog = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="tagSubmitting" native-type="submit">{{ t('common.create') }}</el-button>
        </div>
      </el-form>
    </el-dialog>
  </div>
</template>
