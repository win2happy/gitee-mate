<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Plus } from '@element-plus/icons-vue'
import type { Repo } from '@/shared/types'
import { createRepo, type RepoCreateTarget } from '@/api/gitee'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useUiStore } from '@/stores/ui'
import { useFormDraft } from '@/composables/useFormDraft'

interface OrgChoice {
  login: string
  name?: string
}

const props = withDefaults(defineProps<{ modelValue: boolean; orgs?: OrgChoice[] }>(), { orgs: () => [] })
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void; (e: 'created', repo: Repo): void }>()

const { t } = useI18n()
const accountStore = useAccountStore()
const ui = useUiStore()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const gitignoreChoices = ['Java', 'Maven', 'Gradle', 'Node', 'Python', 'Go', 'C', 'C++', 'Rails', 'Android', 'Xcode', 'VisualStudio', 'JetBrains']
const licenseChoices = ['MIT', 'Apache-2.0', 'GPL-3.0', 'BSD-3-Clause', 'MulanPSL-2.0']

const form = reactive({
  target: '__user__',
  name: '',
  path: '',
  description: '',
  homepage: '',
  private: false,
  autoInit: true,
  gitignoreTemplate: '',
  licenseTemplate: '',
  hasIssues: true,
  hasWiki: true,
  canComment: true,
})

const submitting = ref(false)
const error = ref('')

const draft = useFormDraft(() => `${accountStore.currentAccountId || 'guest'}:create-repo`, form)

const pathError = computed(() => {
  // 路径留空时将与仓库名称一致，因此需要同时校验名称能否作为合法路径
  const value = form.path.trim() || form.name.trim()
  if (!value) return ''
  return /^[A-Za-z0-9._-]+$/.test(value) ? '' : t('repo.createPathInvalid')
})

const targetLabel = computed(() => {
  if (form.target === '__user__') {
    return t('repo.createTargetPersonal', { login: accountStore.currentAccount?.login || '—' })
  }
  const org = props.orgs.find((item) => item.login === form.target)
  return org?.name && org.name !== org.login ? `${org.name} (${org.login})` : form.target
})

function resetForm() {
  form.target = '__user__'
  form.name = ''
  form.path = ''
  form.description = ''
  form.homepage = ''
  form.private = false
  form.autoInit = true
  form.gitignoreTemplate = ''
  form.licenseTemplate = ''
  form.hasIssues = true
  form.hasWiki = true
  form.canComment = true
  error.value = ''
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      error.value = ''
      draft.markClean()
      if (draft.restore()) ui.info(t('common.draftRestored'))
      // 组织列表异步加载完成后，若当前选择已不存在则回到个人空间
      if (form.target !== '__user__' && !props.orgs.some((item) => item.login === form.target)) form.target = '__user__'
    }
  },
)

watch(
  () => props.orgs,
  (list) => {
    if (form.target !== '__user__' && !list.some((item) => item.login === form.target)) form.target = '__user__'
  },
)

async function submit() {
  if (submitting.value) return
  error.value = ''
  const accountId = accountStore.currentAccountId
  if (!accountId) {
    error.value = t('repo.createNeedAccount')
    return
  }
  const name = form.name.trim()
  if (!name) {
    error.value = t('repo.createNameRequired')
    return
  }
  if (pathError.value) {
    error.value = pathError.value
    return
  }
  const target: RepoCreateTarget = form.target === '__user__' ? { kind: 'user' } : { kind: 'org', org: form.target }
  const visibility = form.private ? t('repo.createPrivateLabel') : t('repo.createPublic')
  try {
    // 按需求文档要求，创建仓库属于需二次确认的操作
    await ElMessageBox.confirm(t('repo.createConfirm', { target: targetLabel.value, visibility, name }), t('repo.createConfirmTitle'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
    })
  } catch {
    return
  }
  submitting.value = true
  try {
    const repo = await createRepo(accountId, target, {
      name,
      path: form.path.trim() || name,
      description: form.description,
      homepage: form.homepage,
      private: form.private,
      autoInit: form.autoInit,
      gitignoreTemplate: form.gitignoreTemplate,
      licenseTemplate: form.licenseTemplate,
      hasIssues: form.hasIssues,
      hasWiki: form.hasWiki,
      canComment: form.canComment,
    })
    visible.value = false
    resetForm()
    draft.clear()
    emit('created', repo)
  } catch (err) {
    const apiError = toGiteeApiError(err)
    const translated = String(t(`error.${apiError.code}`))
    error.value = apiError.message && apiError.message !== 'Unprocessable Entity' && apiError.message !== translated ? apiError.message : translated
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="t('repo.createTitle')"
    width="min(660px, calc(100vw - 24px))"
    :close-on-click-modal="false"
    class="gm-repo-create-dialog"
    @closed="resetForm"
  >
    <el-form label-position="top" @submit.prevent="submit">
      <div class="gm-form-grid">
        <el-form-item :label="t('repo.createTarget')" required>
          <el-select v-model="form.target" style="width: 100%">
            <el-option :label="t('repo.createTargetPersonal', { login: accountStore.currentAccount?.login || '—' })" value="__user__" />
            <el-option
              v-for="item in orgs"
              :key="item.login"
              :label="item.name && item.name !== item.login ? `${item.name} (${item.login})` : item.login"
              :value="item.login"
            />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('repo.createName')" required>
          <el-input v-model="form.name" :placeholder="t('repo.createNamePlaceholder')" maxlength="80" />
        </el-form-item>
        <el-form-item :label="t('repo.createPath')" :error="pathError">
          <el-input v-model="form.path" :placeholder="t('repo.createPathPlaceholder')" maxlength="100" />
        </el-form-item>
        <el-form-item :label="t('repo.createVisibility')">
          <div class="gm-flex gm-visibility-row">
            <el-switch v-model="form.private" />
            <span>{{ form.private ? t('repo.createPrivateLabel') : t('repo.createPublic') }}</span>
            <span class="gm-small gm-tertiary">{{ form.private ? t('repo.createPrivateHint') : t('repo.createPublicHint') }}</span>
          </div>
        </el-form-item>
      </div>
      <el-form-item :label="t('repo.createDesc')">
        <el-input v-model="form.description" type="textarea" :rows="2" :placeholder="t('repo.createDescPlaceholder')" maxlength="300" />
      </el-form-item>
      <div class="gm-form-grid">
        <el-form-item :label="t('repo.createHomepage')">
          <el-input v-model="form.homepage" placeholder="https://example.com" />
        </el-form-item>
        <el-form-item :label="t('repo.createLicense')">
          <el-select v-model="form.licenseTemplate" filterable allow-create clearable :placeholder="t('repo.createLicensePlaceholder')" style="width: 100%">
            <el-option v-for="item in licenseChoices" :key="item" :label="item" :value="item" />
          </el-select>
        </el-form-item>
      </div>
      <el-form-item :label="t('repo.createInit')">
        <div class="gm-flex-col" style="gap: 8px; width: 100%">
          <div class="gm-flex" style="align-items: center; gap: 8px">
            <el-switch v-model="form.autoInit" />
            <span class="gm-small">{{ t('repo.createAutoInit') }}</span>
          </div>
          <el-select
            v-model="form.gitignoreTemplate"
            filterable
            allow-create
            clearable
            :disabled="!form.autoInit"
            :placeholder="t('repo.createGitignorePlaceholder')"
            class="gm-gitignore-select"
          >
            <el-option v-for="item in gitignoreChoices" :key="item" :label="item" :value="item" />
          </el-select>
          <div class="gm-small gm-tertiary">{{ t('repo.createInitHint') }}</div>
        </div>
      </el-form-item>
      <el-form-item :label="t('repo.createFeatures')">
        <div class="gm-flex-wrap gm-flex" style="gap: 4px 16px">
          <el-checkbox v-model="form.hasIssues">{{ t('repo.createHasIssues') }}</el-checkbox>
          <el-checkbox v-model="form.hasWiki">{{ t('repo.createHasWiki') }}</el-checkbox>
          <el-checkbox v-model="form.canComment">{{ t('repo.createCanComment') }}</el-checkbox>
        </div>
      </el-form-item>
      <el-alert v-if="error" type="error" :closable="false" show-icon :title="error" class="gm-mb-8" />
      <div class="gm-flex gm-create-actions">
        <el-button @click="visible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="submitting" native-type="submit">
          <el-icon><Plus /></el-icon>
          <span>{{ t('repo.createSubmit') }}</span>
        </el-button>
      </div>
    </el-form>
  </el-dialog>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
.gm-visibility-row {
  align-items: center;
  flex-wrap: wrap;
}
.gm-gitignore-select {
  width: 240px;
}
.gm-create-actions {
  justify-content: flex-end;
  gap: 8px;
}
.gm-create-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
@media (max-width: 640px) {
  .gm-form-grid {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .gm-gitignore-select {
    width: 100%;
  }
  .gm-create-actions {
    position: sticky;
    bottom: 0;
    padding-top: 8px;
  }
  .gm-create-actions :deep(.el-button) {
    flex: 1;
  }
}
</style>
