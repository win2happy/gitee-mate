import { GiteeApiError, mapHttpStatus, toGiteeApiError } from '@/shared/errors'
import { redactUrl } from '@/shared/redact'
import { sleep } from '@/shared/format'
import { emitNetworkLog } from '@/shared/logBus'
import type { RateLimitInfo } from '@/shared/types'

export const GITEE_API_BASE = 'https://gitee.com/api/v5'
export const GITEE_OAUTH_TOKEN_URL = 'https://gitee.com/oauth/token'
export const APP_USER_AGENT = `GiteeMate/${__APP_VERSION__}`

export type AuthMode = 'header' | 'query'

export interface AuthContext {
  accountId: string
  token: string
  authMode: AuthMode
  login?: string
}

export interface ApiMeta {
  status: number
  rateLimit: RateLimitInfo
  headers: Headers
}

export interface ApiResult<T> {
  data: T
  meta: ApiMeta
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: Record<string, unknown>
  body?: Record<string, unknown> | unknown[] | null
  formData?: FormData
  /** 以 application/x-www-form-urlencoded 提交的字段（部分 Gitee POST 接口仅接受表单格式） */
  urlencoded?: Record<string, unknown>
  headers?: Record<string, string>
  responseType?: 'json' | 'text' | 'response'
  withMeta?: boolean
  timeoutMs?: number
  retries?: number
  signal?: AbortSignal
  /** 公开接口：不附带令牌 */
  public?: boolean
  /** 禁用 401 时从 header 切换为 access_token 参数的自动回退 */
  noAuthFallback?: boolean
  logAction?: string
  accept?: string
  /** 内部使用：指定访问令牌（如校验新令牌时使用） */
  overrideAuth?: AuthContext
}

type AuthResolver = (accountId: string) => Promise<AuthContext | null>

let authResolver: AuthResolver | null = null
let authFallbackHandler: ((accountId: string) => void | Promise<void>) | null = null

export function setAuthResolver(fn: AuthResolver | null): void {
  authResolver = fn
}

export function setAuthFallbackHandler(fn: ((accountId: string) => void | Promise<void>) | null): void {
  authFallbackHandler = fn
}

export function buildApiUrl(path: string, query?: Record<string, unknown>, token?: string): string {
  const base = path.startsWith('http') ? path : `${GITEE_API_BASE}${path.startsWith('/') ? '' : '/'}${path}`
  const url = new URL(base)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== undefined && item !== null && item !== '') url.searchParams.append(key, String(item))
        }
      } else {
        url.searchParams.set(key, String(value))
      }
    }
  }
  if (token) url.searchParams.set('access_token', token)
  return url.toString()
}

function parseRateLimit(headers: Headers): RateLimitInfo {
  const limit = Number(headers.get('x-ratelimit-limit') ?? '')
  const remaining = Number(headers.get('x-ratelimit-remaining') ?? '')
  const reset = Number(headers.get('x-ratelimit-reset') ?? '')
  const hasAny = Number.isFinite(limit) || Number.isFinite(remaining)
  if (!hasAny || (headers.get('x-ratelimit-limit') === null && headers.get('x-ratelimit-remaining') === null)) {
    return { source: 'unknown' }
  }
  return {
    limit: Number.isFinite(limit) && headers.get('x-ratelimit-limit') !== null ? limit : undefined,
    remaining: Number.isFinite(remaining) && headers.get('x-ratelimit-remaining') !== null ? remaining : undefined,
    resetAt: Number.isFinite(reset) && reset > 0 ? reset : undefined,
    source: 'header',
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds)
  const date = Date.parse(value)
  if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000))
  return undefined
}

function flattenErrorValue(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : []
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)]
  if (Array.isArray(value)) return value.flatMap(flattenErrorValue)
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).flatMap(flattenErrorValue)
  }
  return []
}

function extractErrorMessage(rawText: string, fallback: string): { message: string; parsed: unknown } {
  if (!rawText) return { message: fallback, parsed: undefined }
  try {
    const parsed = JSON.parse(rawText) as unknown
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      const candidates: string[] = []
      // 兼容 {"message":"..."}、{"error":"..."}、{"error":{"base":["..."]}}、{"errors":[...]} 等格式
      for (const key of ['message', 'error_description', 'error', 'errors', 'base']) {
        const value = record[key]
        if (typeof value === 'string') {
          if (value.trim()) candidates.push(value.trim())
        } else if (value !== undefined && value !== null) {
          candidates.push(...flattenErrorValue(value))
        }
      }
      const unique = Array.from(new Set(candidates.filter(Boolean)))
      if (unique.length) return { message: unique.join('; ').slice(0, 500), parsed }
    }
    return { message: rawText.slice(0, 300) || fallback, parsed }
  } catch {
    return { message: rawText.slice(0, 300) || fallback, parsed: rawText }
  }
}

function isIdempotentMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD'
}

function backoffDelay(attempt: number, retryAfterSeconds?: number): number | null {
  if (retryAfterSeconds !== undefined) {
    if (retryAfterSeconds > 12) return null
    return retryAfterSeconds * 1000
  }
  return Math.min(4000, 450 * Math.pow(2, attempt) + Math.floor(Math.random() * 200))
}

async function executeRequest<T>(
  accountId: string,
  opts: ApiRequestOptions,
  counter: { retries: number } = { retries: 0 },
): Promise<ApiResult<T>> {
  const method = opts.method ?? 'GET'
  const idempotent = isIdempotentMethod(method) && !opts.formData
  const maxRetries = opts.retries ?? (idempotent ? 2 : 0)
  let attempts = 0
  let triedFallback = false
  let lastError: GiteeApiError | null = null

  let auth: AuthContext | null = null
  if (!opts.public && accountId) {
    if (opts.overrideAuth) {
      auth = opts.overrideAuth
    } else if (authResolver) {
      auth = await authResolver(accountId)
    }
    if (!auth) {
      throw new GiteeApiError({
        code: 'AUTH_INVALID',
        message: 'Account token is missing or account does not exist',
      })
    }
  }

  let authMode: AuthMode = auth?.authMode ?? 'query'

  while (attempts <= maxRetries) {
    attempts++
    const controller = new AbortController()
    let timedOut = false
    const timeoutMs = opts.timeoutMs ?? 15000
    const timeoutId = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const onExternalAbort = () => controller.abort()
    if (opts.signal) {
      if (opts.signal.aborted) {
        clearTimeout(timeoutId)
        throw new GiteeApiError({ code: 'CANCELLED', message: 'Request canceled' })
      }
      opts.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    try {
      const queryToken = auth && !opts.public && authMode === 'query' ? auth.token : undefined
      const url = buildApiUrl(opts.path, opts.query, queryToken)

      const headers: Record<string, string> = {
        Accept: opts.accept ?? 'application/json',
        ...(opts.headers ?? {}),
      }
      if (auth && !opts.public && authMode === 'header') {
        headers.Authorization = `token ${auth.token}`
      }

      let body: BodyInit | undefined
      if (opts.formData) {
        if (auth && !opts.public && authMode === 'query') opts.formData.set('access_token', auth.token)
        body = opts.formData
      } else if (opts.urlencoded) {
        const params = new URLSearchParams()
        for (const [key, value] of Object.entries(opts.urlencoded)) {
          if (value === undefined || value === null || value === '') continue
          params.set(key, String(value))
        }
        if (auth && !opts.public && authMode === 'query') params.set('access_token', auth.token)
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
        body = params.toString()
      } else if (opts.body !== undefined && opts.body !== null) {
        let payload = opts.body
        if (auth && !opts.public && authMode === 'query' && !Array.isArray(payload)) {
          payload = { ...(payload as Record<string, unknown>), access_token: auth.token }
        }
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify(payload)
      } else if (auth && !opts.public && authMode === 'query' && method !== 'GET') {
        // 没有请求体的写操作也把 access_token 放入表单体，兼容只读取 body 的端点
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify({ access_token: auth.token })
      }

      const response = await fetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        redirect: 'follow',
        credentials: 'omit',
        cache: 'no-store',
      })
      clearTimeout(timeoutId)
      if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort)

      const rateLimit = parseRateLimit(response.headers)
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'))

      if (!response.ok) {
        const rawText = await response.text().catch(() => '')
        const { message, parsed } = extractErrorMessage(rawText, response.statusText || `HTTP ${response.status}`)

        // Authorization: token 不被接受时，自动降级为官方 access_token 参数
        if (
          response.status === 401 &&
          auth &&
          !opts.public &&
          authMode === 'header' &&
          !opts.noAuthFallback &&
          !triedFallback
        ) {
          triedFallback = true
          authMode = 'query'
          attempts-- // 回退不算一次重试
          if (accountId) {
            try {
              await authFallbackHandler?.(accountId)
            } catch {
              // 忽略持久化失败
            }
          }
          continue
        }

        const mapped = mapHttpStatus(response.status, message, {
          rateLimited: response.status === 429 || (response.status === 403 && rateLimit.remaining === 0),
        })
        const err = new GiteeApiError({
          code: mapped.code,
          message,
          status: response.status,
          statusText: response.statusText,
          retryable: mapped.retryable,
          raw: parsed,
          rateLimit,
          retryAfterSeconds: retryAfter,
        })
        lastError = err
        const canRetry =
          mapped.retryable && attempts <= maxRetries && (idempotent || response.status === 429 || response.status === 403)
        if (canRetry) {
          const delay = backoffDelay(attempts - 1, retryAfter)
          if (delay !== null) {
          counter.retries++
            await sleep(delay)
            continue
          }
        }
        throw err
      }

      let data: unknown
      if (opts.responseType === 'response') {
        data = response
      } else if (opts.responseType === 'text') {
        data = await response.text()
      } else {
        const text = await response.text()
        if (!text) {
          data = undefined
        } else {
          try {
            data = JSON.parse(text)
          } catch {
            data = text
          }
        }
      }
      return { data: data as T, meta: { status: response.status, rateLimit, headers: response.headers } }
    } catch (error) {
      clearTimeout(timeoutId)
      if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort)

      if (error instanceof GiteeApiError) throw error

      if (opts.signal?.aborted && !timedOut) {
        throw new GiteeApiError({ code: 'CANCELLED', message: 'Request canceled' })
      }

      const aborted = (error as { name?: string })?.name === 'AbortError' || timedOut
      const apiError = aborted
        ? new GiteeApiError({
            code: 'TIMEOUT',
            message: `Request timeout after ${timeoutMs}ms`,
            retryable: true,
          })
        : new GiteeApiError({
            code: 'NETWORK_ERROR',
            message: error instanceof Error ? error.message : String(error),
            retryable: true,
            raw: error,
          })

      lastError = apiError
      if (attempts <= maxRetries && idempotent) {
          counter.retries++
        const delay = backoffDelay(attempts - 1)
        if (delay !== null) {
          await sleep(delay)
          continue
        }
      }
      throw apiError
    } finally {
      clearTimeout(timeoutId)
    }
  }

  throw (
    lastError ??
    new GiteeApiError({ code: 'UNKNOWN', message: 'Request failed', retryable: false })
  )
}

export async function apiRequest<T>(accountId: string, opts: ApiRequestOptions): Promise<T> {
  const result = await apiRequestWithMeta<T>(accountId, opts)
  return result.data
}

export async function apiRequestWithMeta<T>(accountId: string, opts: ApiRequestOptions): Promise<ApiResult<T>> {
  const startedAt = Date.now()
  const method = opts.method ?? 'GET'
  const counter = { retries: 0 }
  try {
    const result = await executeRequest<T>(accountId, opts, counter)
    emitNetworkLog({
      timestamp: new Date().toISOString(),
      method,
      path: redactUrl(opts.path),
      status: result.meta.status,
      durationMs: Date.now() - startedAt,
      retries: counter.retries,
      level: 'info',
      accountId: accountId || undefined,
      action: opts.logAction,
    })
    return result
  } catch (error) {
    const apiError = toGiteeApiError(error)
    emitNetworkLog({
      timestamp: new Date().toISOString(),
      method,
      path: redactUrl(opts.path),
      status: apiError.status,
      durationMs: Date.now() - startedAt,
      retries: counter.retries,
      errorCode: apiError.code,
      level: apiError.code === 'CANCELLED' ? 'debug' : 'error',
      accountId: accountId || undefined,
      action: opts.logAction,
    })
    throw apiError
  }
}

export interface OAuthTokenResponse {
  access_token: string
  token_type?: string
  scope?: string
  refresh_token?: string
  expires_in?: number
  created_at?: number
  error?: string
  error_description?: string
}

/** OAuth 授权码换取访问令牌（直连 Gitee OAuth 服务） */
export async function exchangeOAuthCode(params: {
  clientId: string
  clientSecret: string
  code: string
  redirectUri: string
}): Promise<OAuthTokenResponse> {
  const query = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
  })
  let response: Response
  try {
    response = await fetch(`${GITEE_OAUTH_TOKEN_URL}?${query.toString()}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: query.toString(),
      credentials: 'omit',
    })
  } catch (error) {
    throw new GiteeApiError({
      code: 'NETWORK_ERROR',
      message: error instanceof Error ? error.message : 'OAuth token request failed',
      retryable: true,
    })
  }
  const text = await response.text().catch(() => '')
  let data: OAuthTokenResponse
  try {
    data = JSON.parse(text) as OAuthTokenResponse
  } catch {
    throw new GiteeApiError({ code: 'SERVER_ERROR', message: text.slice(0, 200) || 'Invalid OAuth response', status: response.status })
  }
  if (!response.ok || !data.access_token) {
    throw new GiteeApiError({
      code: response.status === 401 ? 'AUTH_INVALID' : 'VALIDATION_ERROR',
      message: data.error_description || data.error || `OAuth 授权失败（HTTP ${response.status}）`,
      status: response.status,
      raw: data,
    })
  }
  return data
}

export function buildOAuthAuthorizeUrl(params: { clientId: string; redirectUri: string; scope?: string; state?: string }): string {
  const url = new URL('https://gitee.com/oauth/authorize')
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('response_type', 'code')
  if (params.scope) url.searchParams.set('scope', params.scope)
  if (params.state) url.searchParams.set('state', params.state)
  return url.toString()
}
