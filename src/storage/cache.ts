import { db } from './db'
import { hashString, stableStringify } from '@/shared/format'
import { isCanceled, toGiteeApiError } from '@/shared/errors'
import type { GiteeApiError } from '@/shared/errors'

export interface CacheSetOptions {
  accountId: string
  resource: string
  repoFullName?: string
  ttlMs: number
}

export interface CacheFetchOptions<T> extends CacheSetOptions {
  query?: Record<string, unknown>
  fetcher: () => Promise<T>
  /** 忽略未过期缓存，强制请求 */
  force?: boolean
  /** 请求失败时是否回退到过期缓存（离线浏览） */
  allowStale?: boolean
  /** 自定义缓存键（例如按具体 ID 区分） */
  keySuffix?: string
}

export interface CacheFetchResult<T> {
  data: T
  fromCache: boolean
  cachedAt?: number
  /** 命中过期缓存且刷新失败（离线/错误） */
  stale: boolean
  error?: GiteeApiError
}

const KEY_PREFIX = 'gitee-mate:v1'
const CACHE_ENTRY_VERSION = 1

export function makeCacheKey(accountId: string, resource: string, repoFullName?: string, query?: Record<string, unknown>, keySuffix?: string): string {
  const queryHash = hashString(stableStringify(query ?? {}))
  const repoPart = repoFullName ? repoFullName : '-'
  const suffix = keySuffix ? `:${keySuffix}` : ''
  return `${KEY_PREFIX}:${accountId}:${resource}:${repoPart}:${queryHash}${suffix}`
}

function estimateBytes(data: unknown): number {
  try {
    const json = JSON.stringify(data) ?? ''
    return new TextEncoder().encode(json).length
  } catch {
    return 0
  }
}

export async function cacheGet<T = unknown>(key: string): Promise<{ data: T; createdAt: number; expired: boolean } | null> {
  const entry = await db.cache.get(key)
  if (!entry) return null
  return { data: entry.data as T, createdAt: entry.createdAt, expired: entry.expiresAt <= Date.now() }
}

export async function cacheSet<T>(key: string, data: T, options: CacheSetOptions): Promise<void> {
  const now = Date.now()
  await db.cache.put({
    key,
    data,
    createdAt: now,
    expiresAt: now + Math.max(0, options.ttlMs),
    version: CACHE_ENTRY_VERSION,
    accountId: options.accountId,
    resource: options.resource,
    repoFullName: options.repoFullName,
    sizeBytes: estimateBytes(data),
  })
}

export async function cacheDelete(key: string): Promise<void> {
  await db.cache.delete(key)
}

export async function invalidateCache(accountId: string, filter: { resource?: string; repoFullName?: string } = {}): Promise<number> {
  let collection = db.cache.where('accountId').equals(accountId)
  if (filter.resource && filter.repoFullName) {
    collection = db.cache.where('[accountId+resource]').equals([accountId, filter.resource]).filter((e) => e.repoFullName === filter.repoFullName)
  } else if (filter.resource) {
    collection = db.cache.where('[accountId+resource]').equals([accountId, filter.resource])
  } else if (filter.repoFullName) {
    collection = collection.filter((e) => e.repoFullName === filter.repoFullName)
  }
  const keys = await collection.primaryKeys()
  if (keys.length) await db.cache.bulkDelete(keys)
  return keys.length
}

export async function clearAccountCache(accountId: string): Promise<number> {
  const keys = await db.cache.where('accountId').equals(accountId).primaryKeys()
  if (keys.length) await db.cache.bulkDelete(keys)
  return keys.length
}

export async function clearAllCache(): Promise<number> {
  const count = await db.cache.count()
  await db.cache.clear()
  return count
}

export async function pruneExpiredCache(now = Date.now()): Promise<number> {
  const keys = await db.cache.where('expiresAt').below(now).primaryKeys()
  if (keys.length) await db.cache.bulkDelete(keys)
  return keys.length
}

export interface CacheStats {
  count: number
  bytes: number
  byResource: Record<string, { count: number; bytes: number }>
}

export async function cacheStats(accountId?: string): Promise<CacheStats> {
  const entries = accountId ? await db.cache.where('accountId').equals(accountId).toArray() : await db.cache.toArray()
  const stats: CacheStats = { count: entries.length, bytes: 0, byResource: {} }
  for (const entry of entries) {
    const bytes = entry.sizeBytes || 0
    stats.bytes += bytes
    const bucket = (stats.byResource[entry.resource] ??= { count: 0, bytes: 0 })
    bucket.count++
    bucket.bytes += bytes
  }
  return stats
}

/**
 * 缓存优先 + 后台刷新基础函数：
 * - 未过期缓存直接返回；
 * - force 或缓存过期时请求接口，成功后写入缓存；
 * - 请求失败且存在旧缓存时返回旧数据并标记 stale（离线可读）。
 */
export async function cachedFetch<T>(options: CacheFetchOptions<T>): Promise<CacheFetchResult<T>> {
  const key = makeCacheKey(options.accountId, options.resource, options.repoFullName, options.query, options.keySuffix)
  const entry = await db.cache.get(key)
  const now = Date.now()
  if (!options.force && entry && entry.expiresAt > now) {
    return { data: entry.data as T, fromCache: true, cachedAt: entry.createdAt, stale: false }
  }
  try {
    const data = await options.fetcher()
    await cacheSet(key, data, options)
    return { data, fromCache: false, cachedAt: Date.now(), stale: false }
  } catch (error) {
    if (isCanceled(error)) throw error
    const apiError = toGiteeApiError(error)
    if (options.allowStale !== false && entry) {
      return { data: entry.data as T, fromCache: true, cachedAt: entry.createdAt, stale: true, error: apiError }
    }
    throw apiError
  }
}

/** 供测试或清理逻辑删除某类缓存 */
export async function clearAccountResource(accountId: string, resource: string): Promise<number> {
  return invalidateCache(accountId, { resource })
}
