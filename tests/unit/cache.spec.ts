import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db, ensureDbReady } from '@/storage/db'
import {
  cacheGet,
  cacheSet,
  cacheStats,
  cachedFetch,
  clearAccountCache,
  clearAllCache,
  invalidateCache,
  makeCacheKey,
  pruneExpiredCache,
} from '@/storage/cache'
import { GiteeApiError } from '@/shared/errors'

beforeEach(async () => {
  await ensureDbReady()
  await db.cache.clear()
})

describe('缓存键与缓存读写', () => {
  it('缓存键按账号隔离且对查询键顺序不敏感', () => {
    const a = makeCacheKey('acc_a', 'issues', 'o/r', { page: 1, state: 'open' })
    const b = makeCacheKey('acc_a', 'issues', 'o/r', { state: 'open', page: 1 })
    const c = makeCacheKey('acc_b', 'issues', 'o/r', { page: 1, state: 'open' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).toContain('gitee-mate:v1:acc_a:issues:o/r:')
  })

  it('写入后可按 key 读取并识别过期', async () => {
    const key = makeCacheKey('acc', 'repos')
    await cacheSet(key, { items: [1, 2] }, { accountId: 'acc', resource: 'repos', ttlMs: 60000 })
    const entry = await cacheGet<{ items: number[] }>(key)
    expect(entry?.data.items).toEqual([1, 2])
    expect(entry?.expired).toBe(false)
    const expiredKey = makeCacheKey('acc', 'repos', undefined, { page: 2 })
    await cacheSet(expiredKey, { items: [] }, { accountId: 'acc', resource: 'repos', ttlMs: 0 })
    const expired = await cacheGet(expiredKey)
    expect(expired?.expired).toBe(true)
  })
})

describe('cachedFetch：缓存优先、强制刷新与离线回退', () => {
  it('未过期缓存不触发请求；force 时重新请求', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce({ items: ['first'] }).mockResolvedValueOnce({ items: ['second'] })
    const opts = { accountId: 'acc1', resource: 'repos', query: { page: 1 }, ttlMs: 60000, fetcher }
    const first = await cachedFetch<{ items: string[] }>(opts)
    expect(first.fromCache).toBe(false)
    expect(first.data.items).toEqual(['first'])
    const second = await cachedFetch<{ items: string[] }>(opts)
    expect(second.fromCache).toBe(true)
    expect(second.data.items).toEqual(['first'])
    expect(fetcher).toHaveBeenCalledTimes(1)
    const third = await cachedFetch<{ items: string[] }>({ ...opts, force: true })
    expect(third.fromCache).toBe(false)
    expect(third.data.items).toEqual(['second'])
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('过期且请求失败时回退旧缓存并标记 stale 与错误码', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({ items: ['cached'] })
      .mockRejectedValueOnce(new GiteeApiError({ code: 'NETWORK_ERROR', message: 'offline' }))
    const opts = { accountId: 'acc2', resource: 'issues', query: { state: 'open' }, ttlMs: 0, fetcher }
    await cachedFetch(opts)
    const result = await cachedFetch<{ items: string[] }>(opts)
    expect(result.fromCache).toBe(true)
    expect(result.stale).toBe(true)
    expect(result.data.items).toEqual(['cached'])
    expect(result.error?.code).toBe('NETWORK_ERROR')
  })

  it('无旧缓存且禁用回退时抛出错误', async () => {
    const fetcher = vi.fn().mockRejectedValue(new GiteeApiError({ code: 'RATE_LIMITED', message: 'slow down' }))
    await expect(cachedFetch({ accountId: 'acc3', resource: 'repos', ttlMs: 1000, fetcher, allowStale: false })).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('取消错误不会被当作离线回退', async () => {
    const fetcher = vi.fn().mockRejectedValue(new GiteeApiError({ code: 'CANCELLED', message: 'canceled' }))
    await expect(cachedFetch({ accountId: 'acc4', resource: 'repos', ttlMs: 1000, fetcher })).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})

describe('缓存失效与统计', () => {
  it('按账号、资源与仓库精确失效', async () => {
    await cacheSet(makeCacheKey('a', 'issues', 'o/r1', { page: 1 }), { x: 1 }, { accountId: 'a', resource: 'issues', repoFullName: 'o/r1', ttlMs: 1000 })
    await cacheSet(makeCacheKey('a', 'issues', 'o/r2', { page: 1 }), { x: 2 }, { accountId: 'a', resource: 'issues', repoFullName: 'o/r2', ttlMs: 1000 })
    await cacheSet(makeCacheKey('a', 'repos', undefined), { x: 3 }, { accountId: 'a', resource: 'repos', ttlMs: 1000 })
    await cacheSet(makeCacheKey('b', 'issues', 'o/r1'), { x: 4 }, { accountId: 'b', resource: 'issues', repoFullName: 'o/r1', ttlMs: 1000 })

    const removed = await invalidateCache('a', { resource: 'issues', repoFullName: 'o/r1' })
    expect(removed).toBe(1)
    let stats = await cacheStats()
    expect(stats.count).toBe(3)

    const byAccount = await clearAccountCache('a')
    expect(byAccount).toBe(2)
    stats = await cacheStats()
    expect(stats.count).toBe(1)
    expect(stats.byResource.issues.count).toBe(1)

    await clearAllCache()
    expect((await cacheStats()).count).toBe(0)
  })

  it('pruneExpiredCache 清理过期条目并统计字节数', async () => {
    await cacheSet('expired', { a: 1 }, { accountId: 'x', resource: 'r', ttlMs: 0 })
    await cacheSet('fresh', { a: 2 }, { accountId: 'x', resource: 'r', ttlMs: 60000 })
    const stats = await cacheStats('x')
    expect(stats.count).toBe(2)
    expect(stats.bytes).toBeGreaterThan(0)
    expect(stats.byResource.r.count).toBe(2)
    const pruned = await pruneExpiredCache(Date.now() + 10)
    expect(pruned).toBeGreaterThanOrEqual(1)
    expect(await cacheGet('fresh')).not.toBeNull()
  })
})
