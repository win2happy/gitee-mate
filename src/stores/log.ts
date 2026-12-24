import { defineStore } from 'pinia'
import { db, ensureDbReady } from '@/storage/db'
import { redactDeep, redactString } from '@/shared/redact'
import { setNetworkLogSink, type NetworkLogPayload } from '@/shared/logBus'
import { defaultSettings } from './settings'
import type { LogEntry } from '@/shared/types'

export interface LogFilter {
  type?: 'operation' | 'network' | 'git'
  module?: string
  level?: string
  accountId?: string
  keyword?: string
  from?: number
  to?: number
}

export interface OperationLogInput {
  module: string
  action: string
  result: 'success' | 'failed' | 'canceled'
  accountId?: string
  durationMs?: number
  errorCode?: string
  message: string
  level?: LogEntry['level']
  context?: Record<string, unknown>
  meta?: Record<string, unknown>
}

const MAX_MEMORY_LOGS = 800
let sinkRegistered = false

function truncateText(value: string, max = 4000): string {
  if (!value) return ''
  return value.length > max ? `${value.slice(0, max)}\n…[truncated ${value.length - max} chars]` : value
}

export const useLogStore = defineStore('logs', {
  state: () => ({
    entries: [] as LogEntry[],
    activeType: 'operation' as 'operation' | 'network' | 'git',
    loading: false,
    initialized: false,
    retentionMax: 3000,
    addCounter: 0,
  }),
  getters: {
    totalMemory(state): number {
      return state.entries.length
    },
  },
  actions: {
    async init() {
      if (this.initialized) return
      this.initialized = true
      try {
        await ensureDbReady()
        this.retentionMax = defaultSettings().logRetentionMax
      } catch {
        // IndexedDB 不可用时仅使用内存日志
      }
      if (!sinkRegistered) {
        sinkRegistered = true
        setNetworkLogSink((payload) => {
          void this.logNetwork(payload)
        })
      }
      await this.loadLogs(this.activeType)
    },
    setRetention(max: number) {
      this.retentionMax = Math.max(100, Number(max) || 3000)
    },
    async resolveAlias(accountId?: string): Promise<string | undefined> {
      if (!accountId) return undefined
      try {
        const account = await db.accounts.get(accountId)
        if (!account) return undefined
        return account.note || account.login
      } catch {
        return undefined
      }
    },
    async add(entry: Omit<LogEntry, 'id' | 'timestamp'> & { timestamp?: string }) {
      const full: LogEntry = {
        ...entry,
        timestamp: entry.timestamp ?? new Date().toISOString(),
        message: redactString(entry.message ?? ''),
        action: redactString(entry.action ?? ''),
        context: entry.context ? (redactDeep(entry.context) as Record<string, unknown>) : undefined,
        meta: entry.meta ? (redactDeep(entry.meta) as Record<string, unknown>) : undefined,
      }
      if (!full.accountAlias && full.accountId) {
        full.accountAlias = await this.resolveAlias(full.accountId)
      }
      try {
        await db.logs.add(full as LogEntry)
      } catch {
        // 存储失败时仍保留内存日志
      }
      this.entries.unshift(full)
      if (this.entries.length > MAX_MEMORY_LOGS) this.entries.length = MAX_MEMORY_LOGS
      this.addCounter++
      if (this.addCounter % 40 === 0) {
        await this.enforceRetention()
      }
    },
    async enforceRetention() {
      try {
        const count = await db.logs.count()
        if (count <= this.retentionMax) return
        const excess = count - this.retentionMax
        const oldest = await db.logs.orderBy('timestamp').limit(excess).primaryKeys()
        if (oldest.length) await db.logs.bulkDelete(oldest)
      } catch {
        // ignore
      }
    },
    async logOperation(input: OperationLogInput) {
      await this.add({
        level: input.level ?? (input.result === 'failed' ? 'error' : input.result === 'canceled' ? 'warn' : 'info'),
        type: 'operation',
        module: input.module,
        accountId: input.accountId,
        action: input.action,
        result: input.result,
        durationMs: input.durationMs,
        errorCode: input.errorCode,
        message: input.message,
        context: input.context,
        meta: input.meta,
      })
    },
    async logNetwork(payload: NetworkLogPayload) {
      const failed = !!payload.errorCode
      const statusText = payload.status !== undefined ? String(payload.status) : payload.errorCode ?? 'ERR'
      await this.add({
        level: payload.level,
        type: 'network',
        module: 'api',
        accountId: payload.accountId,
        action: payload.action ?? `${payload.method} ${payload.path}`,
        result: payload.errorCode === 'CANCELLED' ? 'canceled' : failed ? 'failed' : 'success',
        durationMs: payload.durationMs,
        errorCode: payload.errorCode,
        message: `${payload.method} ${payload.path} → ${statusText} (${payload.durationMs}ms)`,
        meta: {
          method: payload.method,
          path: payload.path,
          status: payload.status,
          retries: payload.retries,
        },
      })
    },
    async logGit(payload: {
      op: string
      args: string[]
      cwd: string
      code: number
      durationMs: number
      stdout: string
      stderr: string
      timestamp: string
      taskId?: string
      canceled?: boolean
    }) {
      const command = ['git', ...payload.args].map((arg) => (/[\s"']/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')
      const success = payload.code === 0
      await this.add({
        timestamp: payload.timestamp,
        level: success ? 'info' : payload.canceled ? 'warn' : 'error',
        type: 'git',
        module: 'git',
        action: `git ${payload.op}`,
        result: payload.canceled ? 'canceled' : success ? 'success' : 'failed',
        durationMs: payload.durationMs,
        errorCode: success ? undefined : 'GIT_COMMAND_FAILED',
        message: `${redactString(command)} → exit ${payload.code} (${payload.durationMs}ms)`,
        meta: {
          command: redactString(command),
          cwd: payload.cwd,
          exitCode: payload.code,
          op: payload.op,
          stdout: truncateText(redactString(payload.stdout), 2000),
          stderr: truncateText(redactString(payload.stderr), 2000),
        },
      })
    },
    async loadLogs(type: 'operation' | 'network' | 'git', filter: LogFilter = {}) {
      this.activeType = type
      this.loading = true
      try {
        await ensureDbReady()
        let collection = db.logs.where('type').equals(type)
        const rows = await collection.reverse().sortBy('id')
        let items = rows.reverse() // 时间倒序优先，通过 id 顺序近似
        items = await db.logs.where('type').equals(type).toArray()
        items.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))
        if (filter.module) items = items.filter((e) => e.module === filter.module)
        if (filter.level) items = items.filter((e) => e.level === filter.level)
        if (filter.accountId) items = items.filter((e) => e.accountId === filter.accountId)
        if (filter.from) items = items.filter((e) => Date.parse(e.timestamp) >= (filter.from as number))
        if (filter.to) items = items.filter((e) => Date.parse(e.timestamp) <= (filter.to as number))
        if (filter.keyword) {
          const kw = filter.keyword.toLowerCase()
          items = items.filter((e) =>
            [e.action, e.message, e.errorCode, e.module, e.accountAlias].some((v) => (v ?? '').toLowerCase().includes(kw)),
          )
        }
        this.entries = items.slice(0, 5000)
      } catch {
        this.entries = []
      } finally {
        this.loading = false
      }
    },
    async clear(filter: { type?: LogEntry['type']; before?: number; module?: string; all?: boolean } = {}) {
      try {
        await ensureDbReady()
        let collection = filter.type ? db.logs.where('type').equals(filter.type) : db.logs.toCollection()
        const keys: number[] = []
        await collection.each((entry) => {
          if (entry.id === undefined) return
          if (filter.before && Date.parse(entry.timestamp) >= filter.before) return
          if (filter.module && entry.module !== filter.module) return
          keys.push(entry.id)
        })
        if (keys.length) await db.logs.bulkDelete(keys)
        if (filter.type) await this.loadLogs(filter.type)
        else await this.loadLogs(this.activeType)
      } catch {
        // ignore
      }
    },
    async counts(): Promise<{ operation: number; network: number; git: number }> {
      try {
        await ensureDbReady()
        const [operation, network, git] = await Promise.all([
          db.logs.where('type').equals('operation').count(),
          db.logs.where('type').equals('network').count(),
          db.logs.where('type').equals('git').count(),
        ])
        return { operation, network, git }
      } catch {
        return { operation: 0, network: 0, git: 0 }
      }
    },
  },
})
