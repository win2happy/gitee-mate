<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { QuestionFilled, Link, Warning } from '@element-plus/icons-vue'
import { openExternalUrl } from '@/platform/files'

const { t } = useI18n()
const router = useRouter()

const faqs = [
  'Token', 'TokenScope', 'OAuth', 'Ssh', 'Download', 'Resume', 'Git', 'GitAuth', 'Lock', 'Backup', 'Data', 'RateLimit', 'Unsupported',
]

const errorCodes = [
  'AUTH_INVALID', 'AUTH_SCOPE_INSUFFICIENT', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED', 'CONFLICT', 'VALIDATION_ERROR',
  'NETWORK_ERROR', 'TIMEOUT', 'SERVER_ERROR', 'CANCELLED', 'UNSUPPORTED', 'UNKNOWN', 'GIT_NOT_INSTALLED', 'DISK_FULL', 'PATH_UNSAFE', 'DECRYPT_FAILED',
]

const links = [
  { key: 'linkGiteeTokens', url: 'https://gitee.com/profile/personal_access_tokens' },
  { key: 'linkGiteeSsh', url: 'https://gitee.com/profile/sshkeys' },
  { key: 'linkGiteeApi', url: 'https://gitee.com/api/v5/swagger' },
  { key: 'linkGiteeOauth', url: 'https://gitee.com/api/v5/oauth_doc' },
  { key: 'linkDesktopGit', url: 'https://git-scm.com/downloads' },
]

const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0'

function openLink(url: string) {
  void openExternalUrl(url)
}
</script>

<template>
  <div class="gm-page">
    <div class="gm-page-header">
      <div>
        <h2 class="gm-page-title">{{ t('help.title') }}</h2>
        <p class="gm-page-subtitle">{{ t('help.subtitle') }}</p>
      </div>
      <div class="gm-page-actions">
        <el-button @click="router.push('/logs?tab=diagnostics')">{{ t('help.contactGoLogs') }}</el-button>
      </div>
    </div>

    <div class="gm-card">
      <p class="gm-small gm-muted" style="margin: 0 0 10px">{{ t('help.intro') }}</p>
      <div class="gm-flex-wrap gm-flex">
        <el-button size="small" @click="router.push('/accounts')">{{ t('nav.accounts') }}</el-button>
        <el-button size="small" @click="router.push('/settings?tab=git')">{{ t('ui.tabGit') }}</el-button>
        <el-button size="small" @click="router.push('/settings?tab=data')">{{ t('ui.tabData') }}</el-button>
        <el-button size="small" @click="router.push('/settings?tab=security')">{{ t('ui.tabSecurity') }}</el-button>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('help.localOnlyNotice') }} · {{ t('help.versionInfo', { version: appVersion }) }}</div>
    </div>

    <div class="gm-card">
      <div class="gm-card-title">{{ t('help.title') }}</div>
      <el-collapse accordion>
        <el-collapse-item v-for="item in faqs" :key="item" :name="item">
          <template #title>
            <span style="font-weight: 500; padding-left: 6px">{{ t(`help.faq${item}Title`) }}</span>
          </template>
          <p class="gm-pre-wrap" style="margin: 0; line-height: 1.75">{{ t(`help.faq${item}Body`) }}</p>
        </el-collapse-item>
      </el-collapse>
    </div>

    <div class="gm-card">
      <div class="gm-card-title">{{ t('help.errorsTitle') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('help.errorsDesc') }}</p>
      <div class="gm-table-wrap">
        <table class="gm-table gm-table-mobile-card">
          <thead>
            <tr>
              <th>{{ t('help.errorCodeCol') }}</th>
              <th>{{ t('help.errorMeaningCol') }}</th>
              <th>{{ t('help.errorActionCol') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="code in errorCodes" :key="code">
              <td data-label="Code"><span class="gm-mono gm-small">{{ code }}</span></td>
              <td data-label="Meaning">{{ t(`help.errorCodes.${code}`) }}</td>
              <td data-label="Action">{{ t(`help.errorActions.${code}`) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="gm-card">
      <div class="gm-card-title">{{ t('help.linksTitle') }}</div>
      <div class="gm-flex-col" style="gap: 8px">
        <button v-for="link in links" :key="link.key" class="gm-link-btn" style="text-align: left; display: inline-flex; align-items: center; gap: 6px" @click="openLink(link.url)">
          <el-icon><Link /></el-icon><span>{{ t(`help.${link.key}`) }}</span>
        </button>
      </div>
    </div>

    <div class="gm-card">
      <div class="gm-card-title">{{ t('help.contactTitle') }}</div>
      <p class="gm-small gm-muted" style="margin-top: 0">{{ t('help.contactDesc') }}</p>
      <div class="gm-flex-wrap gm-flex">
        <el-button type="primary" @click="router.push('/logs?tab=diagnostics')">{{ t('help.contactGoLogs') }}</el-button>
      </div>
      <div class="gm-small gm-tertiary gm-mt-8">{{ t('help.localOnlyNotice') }}</div>
    </div>
  </div>
</template>
