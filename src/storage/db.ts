import Dexie, { type Table } from 'dexie'
import type {
  Account,
  DownloadTask,
  FavoriteEntry,
  FileFavoriteEntry,
  LocalRepo,
  LogEntry,
  RecentRepoEntry,
  SearchHistoryEntry,
} from '@/shared/types'

export interface CacheEntry<T = unknown> {
  key: string
  data: T
  createdAt: number
  expiresAt: number
  etag?: string
  version: number
  accountId: string
  resource: string
  repoFullName?: string
  sizeBytes: number
}

export interface KvEntry {
  key: string
  value: unknown
}

export const SCHEMA_VERSION = 3
export const DB_NAME = 'gitee-mate'

export class GiteeMateDB extends Dexie {
  accounts!: Table<Account, string>
  cache!: Table<CacheEntry, string>
  logs!: Table<LogEntry, number>
  downloads!: Table<DownloadTask, string>
  favorites!: Table<FavoriteEntry, string>
  fileFavorites!: Table<FileFavoriteEntry, string>
  recentRepos!: Table<RecentRepoEntry, string>
  localRepos!: Table<LocalRepo, string>
  searchHistory!: Table<SearchHistoryEntry, number>
  kv!: Table<KvEntry, string>

  constructor(name = DB_NAME) {
    super(name)
    // 数据库结构版本 v1。后续变更通过新增 version(n).stores(...).upgrade(...) 与下方 migrations 同步维护。
    this.version(1).stores({
      accounts: 'id, login, status, group, createdAt',
      cache: 'key, accountId, expiresAt, resource, repoFullName, [accountId+resource]',
      logs: '++id, timestamp, type, module, accountId, level',
      downloads: 'id, accountId, status, createdAt, repoFullName',
      favorites: 'id, accountId, repoFullName, group, createdAt',
      recentRepos: 'id, accountId, visitedAt',
      localRepos: 'id, accountId, repoFullName, lastOpenedAt',
      searchHistory: '++id, accountId, createdAt',
      kv: 'key',
    })
    // v2：新增仓库内文件/文件夹收藏表
    this.version(2).stores({
      accounts: 'id, login, status, group, createdAt',
      cache: 'key, accountId, expiresAt, resource, repoFullName, [accountId+resource]',
      logs: '++id, timestamp, type, module, accountId, level',
      downloads: 'id, accountId, status, createdAt, repoFullName',
      favorites: 'id, accountId, repoFullName, group, createdAt',
      fileFavorites: 'id, accountId, repoFullName, createdAt',
      recentRepos: 'id, accountId, visitedAt',
      localRepos: 'id, accountId, repoFullName, lastOpenedAt',
      searchHistory: '++id, accountId, createdAt',
      kv: 'key',
    })
  }
}

export interface Migration {
  version: number
  description: string
  up: (database: GiteeMateDB) => Promise<void>
}

/**
 * 顺序迁移脚本。当前 schemaVersion = 1 为初始结构；
 * 后续升级在这里登记迁移并在 DB 类中增加对应 Dexie version，迁移前自动导出内存备份提示。
 */
export const migrations: Migration[] = [
  {
    version: 1,
    description: '初始化账号、缓存、日志、下载任务、收藏与本地仓库等数据表',
    up: async () => {
      // Dexie 的 version(1).stores 已负责建表
    },
  },
  {
    version: 2,
    description: '清空 API 缓存：修正企业/组织仓库的 owner/name 路径映射后重新拉取仓库数据',
    up: async (database) => {
      await database.cache.clear()
    },
  },
  {
    version: 3,
    description: '新增收藏文件/文件夹表（由 Dexie version(2).stores 建表）',
    up: async () => {
      // 表结构由 Dexie 升级负责，无需迁移数据
    },
  },
]

let readyPromise: Promise<void> | null = null

export async function runMigrations(database: GiteeMateDB = db): Promise<void> {
  const existing = await database.kv.get('schemaVersion')
  const current = typeof existing?.value === 'number' ? existing.value : 0
  if (current >= SCHEMA_VERSION) return
  for (const migration of migrations.sort((a, b) => a.version - b.version)) {
    if (migration.version > current && migration.version <= SCHEMA_VERSION) {
      await migration.up(database)
    }
  }
  await database.kv.put({ key: 'schemaVersion', value: SCHEMA_VERSION })
}

export const db = new GiteeMateDB()

export function ensureDbReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      if (db.isOpen() === false) await db.open()
      await runMigrations(db)
    })().catch((error) => {
      readyPromise = null
      throw error
    })
  }
  return readyPromise
}

export async function resetDbConnectionForTests(): Promise<void> {
  if (db.isOpen()) db.close()
  readyPromise = null
}
