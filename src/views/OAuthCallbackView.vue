<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { exchangeOAuthCode } from '@/api/client'
import { toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useLogStore } from '@/stores/log'
import { useUiStore } from '@/stores/ui'
import StateBlock from '@/components/common/StateBlock.vue'

const OAUTH_SESSION_KEY = 'gitee-mate:oauth-session'

interface OAuthSession {
  clientId: string
  clientSecret: string
  rememberSecret?: boolean
  redirectUri: string
  state: string
  note?: string
  group?: string
}

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const accountStore = useAccountStore()
const logStore = useLogStore()
const ui = useUiStore()

const status = ref<'processing' | 'success' | 'failed'>('processing')
const message = ref('')
const accountLabel = ref('')

async function run() {
  const code = String(route.query.code ?? '')
  const state = String(route.query.state ?? '')
  if (!code) {
    status.value = 'failed'
    message.value = t('account.oauthCallbackNoCode')
    return
  }
  let session: OAuthSession | null = null
  try {
    const raw = sessionStorage.getItem(OAUTH_SESSION_KEY)
    if (raw) session = JSON.parse(raw) as OAuthSession
  } catch {
    session = null
  }
  if (!session) {
    status.value = 'failed'
    message.value = t('account.oauthCallbackMissingSession')
    return
  }
  if (session.state && state && session.state !== state) {
    status.value = 'failed'
    message.value = t('account.oauthStateMismatch')
    return
  }
  try {
    let secret = session.clientSecret
    if (!secret && session.rememberSecret) {
      try {
        const { getSecureStore, OAUTH_CLIENT_SECRET_KEY } = await import('@/storage/secureStore')
        const stored = await getSecureStore().get(OAUTH_CLIENT_SECRET_KEY)
        if (stored) {
          const parsed = JSON.parse(stored) as { clientId?: string; clientSecret?: string }
          if (parsed.clientId === session.clientId) secret = parsed.clientSecret ?? ''
        }
      } catch {
        // ignore
      }
    }
    if (!secret) {
      status.value = 'failed'
      message.value = t('account.oauthSecretRequired')
      return
    }
    const token = await exchangeOAuthCode({
      clientId: session.clientId,
      clientSecret: secret,
      code,
      redirectUri: session.redirectUri,
    })
    const result = await accountStore.addAccountByToken(token.access_token, {
      note: session.note,
      group: session.group,
    })
    if (result.duplicate) {
      await accountStore.updateAccountToken(result.existing.id, token.access_token)
      await accountStore.switchAccount(result.existing.id)
      accountLabel.value = result.existing.note || result.existing.login
    } else {
      await accountStore.switchAccount(result.account.id)
      accountLabel.value = result.account.note || result.account.login
    }
    try {
      sessionStorage.removeItem(OAUTH_SESSION_KEY)
    } catch {
      // ignore
    }
    status.value = 'success'
    ui.success(t('account.oauthCallbackSuccess'))
    await logStore.logOperation({ module: 'account', action: 'oauth.callback', result: 'success', message: `OAuth 授权成功：${accountLabel.value}` })
  } catch (error) {
    const apiError = toGiteeApiError(error)
    status.value = 'failed'
    message.value = t('account.oauthCallbackFailed', { reason: apiError.message })
    await logStore.logOperation({
      module: 'account',
      action: 'oauth.callback',
      result: 'failed',
      message: `OAuth 授权失败：${apiError.message}`,
      errorCode: apiError.code,
    })
  }
}

function back() {
  void router.replace('/accounts')
}

onMounted(() => {
  void run()
})
</script>

<template>
  <div class="gm-page">
    <div class="gm-card" style="max-width: 560px; margin: 40px auto; width: 100%">
      <h2 class="gm-page-title" style="margin-bottom: 12px">{{ t('account.oauthCallbackTitle') }}</h2>
      <StateBlock :loading="status === 'processing'" :loading-text="t('account.oauthCallbackProcessing')" :error="status === 'failed' ? message : ''" empty-text="">
        <div v-if="status === 'success'" style="text-align: center; padding: 12px 0">
          <el-icon :size="40" style="color: var(--gm-success)"><CircleCheck /></el-icon>
          <p style="margin: 10px 0">{{ t('account.oauthCallbackSuccess') }}<strong v-if="accountLabel">：{{ accountLabel }}</strong></p>
          <el-button type="primary" @click="back">{{ t('account.oauthCallbackBack') }}</el-button>
        </div>
      </StateBlock>
      <div v-if="status === 'failed'" style="margin-top: 12px; text-align: center">
        <el-button @click="back">{{ t('account.oauthCallbackBack') }}</el-button>
      </div>
    </div>
  </div>
</template>
