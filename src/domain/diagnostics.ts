import { ensureDbReady, db } from '@/storage/db'
import { cacheStats } from '@/storage/cache'
import { redactString } from '@/shared/redact'
import { checkGitEnvironment } from '@/platform/git'
import { androidBridge, desktopBridge, getPlatform } from '@/platform/types'
import { useSettingsStore } from '@/stores/settings'
import { useLocalGitStore } from '@/stores/localGit'

export interface DiagnosticsOptions {
  includeRepoNames: boolean
  anonymize: boolean
}

function scrubText(input: string, names: string[], options: DiagnosticsOptions): string {
  let text = redactString(input ?? '', { email: options.anonymize })
  if (options.anonymize || !options.includeRepoNames) {
    for (const name of names) {
      if (name && name.length >= 3) text = text.split(name).join('[redacted]')
    }
  }
  if (!options.includeRepoNames) {
    text = text
      .replace(/\b[A-Za-z]:\\[^\s"'|;]+/g, '[path]')
      .replace(/\/(?:Users|home)\/[^\s"'|;]+/g, '[path]')
      .replace(/\b(?:tmp|var|opt)\/[^\s"'|;]+/g, '[path]')
  }
  return text
}

export async function collectDiagnostics(options: DiagnosticsOptions): Promise<Record<string, unknown>> {
  await ensureDbReady()
  const settingsStore = useSettingsStore()
  const settings = settingsStore.settings
  const accounts = await db.accounts.toArray()
  const favorites = await db.favorites.toArray()
  const fileFavorites = await db.fileFavorites.toArray()
  const recent = await db.recentRepos.toArray()
  const localRepos = await db.localRepos.toArray()

  const names = new Set<string>()
  for (const account of accounts) {
    if (account.login) names.add(account.login)
    if (account.note) names.add(account.note)
  }
  if (!options.includeRepoNames) {
    for (const entry of [...favorites, ...recent, ...fileFavorites]) names.add(entry.repoFullName)
    for (const repo of localRepos) {
      names.add(repo.repoFullName)
      if (repo.localPath) names.add(repo.localPath)
    }
  }

  const accountRows = accounts.map((account, index) => ({
    id: options.anonymize ? `account-${index + 1}` : account.id,
    label: options.anonymize ? `account-${index + 1}` : account.note || account.login,
    login: options.anonymize ? undefined : account.login,
    status: account.status,
    statusMessage: account.statusMessage ? scrubText(account.statusMessage, Array.from(names), options) : undefined,
    hasToken: account.hasToken === true,
    authMode: account.authMode,
    scopes: account.scopes,
    lastVerifiedAt: account.lastVerifiedAt,
    rateLimitRemaining: account.rateLimitRemaining,
    cacheTtlMinutes: account.cacheTtlMinutes,
  }))

  let operationCount = 0
  let networkCount = 0
  let gitCount = 0
  const recentFailures: Array<Record<string, unknown>> = []
  try {
    ;[operationCount, networkCount, gitCount] = await Promise.all([
      db.logs.where('type').equals('operation').count(),
      db.logs.where('type').equals('network').count(),
      db.logs.where('type').equals('git').count(),
    ])
    const opLogs = await db.logs.where('type').equals('operation').toArray()
    recentFailures.push(
      ...opLogs
        .filter((e) => e.result === 'failed')
        .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))
        .slice(0, 12)
        .map((entry) => ({
          timestamp: entry.timestamp,
          module: entry.module,
          action: entry.action,
          result: entry.result,
          errorCode: entry.errorCode,
          message: scrubText(entry.message, Array.from(names), options),
        })),
    )
  } catch {
    // 日志表不可读时返回 0
  }
  const downloads = await db.downloads.toArray()
  const downloadSummary: Record<string, number> = {}
  for (const task of downloads) downloadSummary[task.status] = (downloadSummary[task.status] || 0) + 1

  let cache: Record<string, unknown> = {}
  let schemaVersion: unknown = null
  try {
    const stats = await cacheStats()
    cache = {
      entries: stats.count,
      bytes: stats.bytes,
      resources: Object.keys(stats.byResource).sort(),
    }
    const versionRow = await db.kv.get('schemaVersion')
    schemaVersion = versionRow?.value ?? null
  } catch {
    // ignore
  }

  const platform = getPlatform()
  const bridge = desktopBridge()
  const android = androidBridge()
  let os: Record<string, unknown> = {
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    language: typeof navigator !== 'undefined' ? navigator.language : '',
    timezone: (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone
      } catch {
        return ''
      }
    })(),
  }
  if (bridge) {
    try {
      os = { ...(await bridge.getSystemInfo()), timezone: os.timezone }
    } catch {
      // ignore
    }
  } else if (android) {
    os = { ...os, ...android.getSystemInfo() }
  }

  let gitEnv: Record<string, unknown>
  try {
    const localGit = useLocalGitStore()
    const env = localGit.env ?? (await checkGitEnvironment(settings.gitPath || 'git'))
    gitEnv = {
      gitInstalled: env.gitInstalled,
      gitVersion: env.gitVersion,
      sshInstalled: env.sshInstalled,
      sshVersion: env.sshVersion,
      error: env.error ? scrubText(env.error, Array.from(names), options) : undefined,
    }
  } catch (error) {
    gitEnv = { gitInstalled: false, error: error instanceof Error ? error.message : String(error) }
  }

  return {
    collectedAt: new Date().toISOString(),
    app: {
      name: 'GiteeMate',
      version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0',
      platform,
      locale: settings.locale,
      timezone: os.timezone,
    },
    environment: os,
    network: { online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true },
    git: gitEnv,
    accounts: accountRows,
    accountCount: accounts.length,
    cache,
    schemaVersion,
    data: {
      favorites: favorites.length,
      fileFavorites: fileFavorites.length,
      recentRepos: recent.length,
      localRepos: localRepos.length,
      downloads: downloads.length,
      downloadStatus: downloadSummary,
    },
    logs: { operation: operationCount, network: networkCount, git: gitCount },
    recentFailures,
    mobile: android ? { rooted: android.isRooted(), debugging: android.isDebugging() } : undefined,
    settingsSummary: {
      theme: settings.theme,
      locale: settings.locale,
      pageSize: settings.pageSize,
      density: settings.density,
      fontSize: settings.fontSize,
      cacheTtlMinutes: settings.cacheTtlMinutes,
      lockEnabled: settings.lock.enabled,
      lockAutoLock: settings.lock.autoLock,
      privacyMode: settings.privacyMode,
      concurrentDownloads: settings.concurrentDownloads,
      autoResumeDownloads: settings.autoResumeDownloads,
      logRetentionMax: settings.logRetentionMax,
      notifications: {
        desktopEnabled: settings.notificationPrefs.desktopEnabled,
        dnd: settings.notificationPrefs.dnd,
        pollSeconds: settings.notificationPrefs.pollSeconds,
      },
    },
    privacy: {
      includesRepoNamesAndPaths: options.includeRepoNames,
      anonymizedAccounts: options.anonymize,
      note: 'Tokens, private keys, passwords, webhook secrets, full request bodies and file contents are never included.',
    },
  }
}
