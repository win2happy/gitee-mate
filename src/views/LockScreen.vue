<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Lock, Unlock } from '@element-plus/icons-vue'
import { useSettingsStore } from '@/stores/settings'

const { t } = useI18n()
const settingsStore = useSettingsStore()
const secret = ref('')
const error = ref('')
const verifying = ref(false)
const inputRef = ref<{ focus: () => void } | null>(null)

const isPin = computed(() => settingsStore.settings.lock.mode === 'pin')

async function submit() {
  if (!secret.value || verifying.value) return
  verifying.value = true
  error.value = ''
  try {
    const ok = await settingsStore.unlock(secret.value)
    if (!ok) {
      error.value = t('ui.lockUnlockFailed')
      secret.value = ''
      inputRef.value?.focus()
    }
  } finally {
    verifying.value = false
  }
}

async function forgot() {
  try {
    await ElMessageBox.confirm(`${t('ui.lockForgotConfirm')}\n${t('ui.lockForgotHint')}`, t('ui.lockForgot'), {
      type: 'warning',
      confirmButtonText: t('common.confirm'),
      cancelButtonText: t('common.cancel'),
      confirmButtonClass: 'el-button--danger',
    })
    await settingsStore.resetAllLocalData()
  } catch {
    // canceled
  }
}

onMounted(() => {
  setTimeout(() => inputRef.value?.focus(), 100)
})
</script>

<template>
  <div class="gm-lock-screen" role="dialog" aria-modal="true" :aria-label="t('ui.lockLockedTitle')">
    <div class="gm-lock-card">
      <div class="gm-lock-icon">
        <el-icon><Lock /></el-icon>
      </div>
      <h1 style="margin: 0 0 6px; font-size: 20px">{{ t('ui.lockLockedTitle') }}</h1>
      <p class="gm-muted" style="margin: 0 0 18px; font-size: 13px">{{ t('ui.lockLockedDesc') }}</p>
      <form @submit.prevent="submit">
        <el-input
          ref="inputRef"
          v-model="secret"
          :type="isPin ? 'text' : 'password'"
          :inputmode="isPin ? 'numeric' : undefined"
          :maxlength="isPin ? 12 : 64"
          size="large"
          show-password
          :placeholder="isPin ? t('ui.lockPinPlaceholder') : t('ui.lockPasswordPlaceholder')"
          :aria-label="isPin ? t('ui.lockPin') : t('ui.lockPassword')"
          :disabled="verifying"
        >
          <template #prefix>
            <el-icon><Unlock /></el-icon>
          </template>
        </el-input>
        <p v-if="error" class="gm-small" style="color: var(--gm-danger); margin: 8px 0 0" role="alert">{{ error }}</p>
        <el-button type="primary" size="large" native-type="submit" :loading="verifying" style="width: 100%; margin-top: 14px">
          {{ t('ui.lockUnlock') }}
        </el-button>
      </form>
      <div style="margin-top: 14px">
        <el-button link type="danger" size="small" @click="forgot">{{ t('ui.lockForgot') }}</el-button>
      </div>
      <p class="gm-small gm-tertiary" style="margin: 10px 0 0">{{ t('ui.lockForgotHint') }}</p>
    </div>
  </div>
</template>
