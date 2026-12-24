import { ref, shallowRef, watch, type Ref } from 'vue'
import { cachedFetch } from '@/storage/cache'
import { isCanceled, toGiteeApiError } from '@/shared/errors'

export interface PageResult<T> {
  items: T[]
  hasMore: boolean
  total?: number
}

export interface PagedListOptions<T, Q> {
  accountId: () => string
  resource: string
  repoFullName?: () => string | undefined
  query: () => Q
  perPage: () => number
  /** 缓存过期毫秒数 */
  ttlMs: () => number
  fetcher: (args: { accountId: string; query: Q; page: number; perPage: number }) => Promise<PageResult<T>>
  /** 缓存键参数，默认使用 query 与 page、perPage */
  cacheQuery?: (q: Q, page: number, perPage: number) => Record<string, unknown>
  /** 用于判断筛选条件变化的键，变化时自动重新加载 */
  watchKey?: () => string
  immediate?: boolean
  enabled?: () => boolean
}

export function usePagedList<T, Q>(options: PagedListOptions<T, Q>) {
  const items = shallowRef<T[]>([])
  const page = ref(1)
  const hasMore = ref(false)
  const total = ref<number | undefined>(undefined)
  const loading = ref(false)
  const loadingMore = ref(false)
  const refreshing = ref(false)
  const error = ref('')
  const errorCode = ref('')
  const cachedAt = ref<number | undefined>(undefined)
  const fromCache = ref(false)
  const stale = ref(false)
  const initialized = ref(false)
  const loaded = ref(false)
  let seq = 0

  function cacheQuery(q: Q, p: number, perPage: number): Record<string, unknown> {
    if (options.cacheQuery) return options.cacheQuery(q, p, perPage)
    const base = q && typeof q === 'object' ? (q as Record<string, unknown>) : { value: q }
    return { ...base, page: p, perPage }
  }

  async function fetchPage(accountId: string, p: number, force: boolean) {
    const perPage = options.perPage()
    const q = options.query()
    const queryPayload = cacheQuery(q, p, perPage)
    const result = await cachedFetch<PageResult<T>>({
      accountId,
      resource: options.resource,
      repoFullName: options.repoFullName?.(),
      query: queryPayload,
      ttlMs: options.ttlMs(),
      force,
      allowStale: true,
      fetcher: () => options.fetcher({ accountId, query: q, page: p, perPage }),
    })
    return result
  }

  async function loadFirst(force = false): Promise<void> {
    const mySeq = ++seq
    const accountId = options.accountId()
    error.value = ''
    errorCode.value = ''
    if (!accountId || (options.enabled && !options.enabled())) {
      items.value = []
      hasMore.value = false
      total.value = undefined
      page.value = 1
      loading.value = false
      refreshing.value = false
      initialized.value = true
      loaded.value = false
      return
    }
    initialized.value = true
    if (force) refreshing.value = true
    else loading.value = true
    try {
      const result = await fetchPage(accountId, 1, force)
      if (mySeq !== seq) return
      items.value = result.data.items
      hasMore.value = result.data.hasMore
      total.value = result.data.total
      page.value = 1
      cachedAt.value = result.cachedAt
      fromCache.value = result.fromCache
      stale.value = result.stale
      loaded.value = true
      if (result.stale && result.error) {
        error.value = result.error.message
        errorCode.value = result.error.code
      }
    } catch (err) {
      if (isCanceled(err)) return
      if (mySeq !== seq) return
      const apiError = toGiteeApiError(err)
      error.value = apiError.message
      errorCode.value = apiError.code
      if (!loaded.value) {
        items.value = []
        hasMore.value = false
        total.value = undefined
      }
    } finally {
      if (mySeq === seq) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  async function loadMore(): Promise<void> {
    if (loading.value || loadingMore.value || refreshing.value || !hasMore.value) return
    const accountId = options.accountId()
    if (!accountId) return
    const mySeq = seq
    const nextPage = page.value + 1
    loadingMore.value = true
    try {
      const result = await fetchPage(accountId, nextPage, false)
      if (mySeq !== seq) return
      const existing = items.value
      items.value = [...existing, ...result.data.items]
      hasMore.value = result.data.hasMore
      total.value = result.data.total ?? total.value
      page.value = nextPage
      fromCache.value = fromCache.value && result.fromCache
      if (!result.stale) stale.value = false
    } catch (err) {
      if (isCanceled(err)) return
      const apiError = toGiteeApiError(err)
      error.value = apiError.message
      errorCode.value = apiError.code
      if (typeof window !== 'undefined') {
        // 加载更多失败时保留已有数据，由页面提示错误
      }
    } finally {
      loadingMore.value = false
    }
  }

  function reload(force = false): Promise<void> {
    return loadFirst(force)
  }

  function reset() {
    seq++
    items.value = []
    page.value = 1
    hasMore.value = false
    total.value = undefined
    error.value = ''
    errorCode.value = ''
    cachedAt.value = undefined
    fromCache.value = false
    stale.value = false
    loaded.value = false
  }

  if (options.immediate !== false) {
    watch(
      () => {
        const key = options.watchKey
          ? options.watchKey()
          : JSON.stringify({
              q: cacheQuery(options.query(), 1, options.perPage()),
              a: options.accountId(),
              r: options.repoFullName?.(),
              p: options.perPage(),
              e: options.enabled ? options.enabled() : true,
            })
        return key
      },
      () => {
        void loadFirst(false)
      },
      { immediate: true },
    )
  }

  return {
    items,
    page: page as Ref<number>,
    hasMore,
    total,
    loading,
    loadingMore,
    refreshing,
    error,
    errorCode,
    cachedAt,
    fromCache,
    stale,
    initialized,
    loaded,
    reload,
    refresh: () => loadFirst(true),
    loadMore,
    reset,
  }
}
