import type { RateLimitInfo } from './types'

export type ApiErrorCode =
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'AUTH_INVALID'
  | 'AUTH_SCOPE_INSUFFICIENT'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'SERVER_ERROR'
  | 'CANCELLED'
  | 'UNSUPPORTED'
  | 'DECRYPT_FAILED'
  | 'UNKNOWN'

export class GiteeApiError extends Error {
  code: ApiErrorCode
  status?: number
  statusText?: string
  requestId?: string
  retryable: boolean
  raw?: unknown
  rateLimit?: RateLimitInfo
  retryAfterSeconds?: number

  constructor(options: {
    code: ApiErrorCode
    message: string
    status?: number
    statusText?: string
    requestId?: string
    retryable?: boolean
    raw?: unknown
    rateLimit?: RateLimitInfo
    retryAfterSeconds?: number
  }) {
    super(options.message)
    this.name = 'GiteeApiError'
    this.code = options.code
    this.status = options.status
    this.statusText = options.statusText
    this.requestId = options.requestId
    this.retryable = options.retryable ?? false
    this.raw = options.raw
    this.rateLimit = options.rateLimit
    this.retryAfterSeconds = options.retryAfterSeconds
  }
}

export function isGiteeApiError(error: unknown): error is GiteeApiError {
  return error instanceof GiteeApiError || (!!error && typeof error === 'object' && (error as { name?: string }).name === 'GiteeApiError')
}

export function isAbortError(error: unknown): boolean {
  if (!error) return false
  if (isGiteeApiError(error)) return error.code === 'CANCELLED'
  const e = error as { name?: string; code?: string }
  return e.name === 'AbortError' || e.code === 'ABORT_ERR' || e.code === 'ERR_CANCELED'
}

export function isCanceled(error: unknown): boolean {
  return isGiteeApiError(error) && error.code === 'CANCELLED'
}

export function toGiteeApiError(error: unknown): GiteeApiError {
  if (isGiteeApiError(error)) return error
  if (isAbortError(error)) {
    return new GiteeApiError({ code: 'CANCELLED', message: 'Request canceled' })
  }
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
  return new GiteeApiError({ code: 'UNKNOWN', message, retryable: false, raw: error })
}

export function mapHttpStatus(
  status: number,
  message: string,
  headers?: { rateLimited?: boolean },
): { code: ApiErrorCode; retryable: boolean } {
  if (status === 401) return { code: 'AUTH_INVALID', retryable: false }
  if (status === 403) {
    if (headers?.rateLimited || /rate|limit|频繁|过快|quota/i.test(message)) {
      return { code: 'RATE_LIMITED', retryable: true }
    }
    if (/scope|权限范围|授权范围|scope insufficient/i.test(message)) {
      return { code: 'AUTH_SCOPE_INSUFFICIENT', retryable: false }
    }
    return { code: 'FORBIDDEN', retryable: false }
  }
  if (status === 404) return { code: 'NOT_FOUND', retryable: false }
  if (status === 409) return { code: 'CONFLICT', retryable: false }
  if (status === 422 || status === 400) return { code: 'VALIDATION_ERROR', retryable: false }
  if (status === 429) return { code: 'RATE_LIMITED', retryable: true }
  if (status >= 500) return { code: 'SERVER_ERROR', retryable: true }
  return { code: 'UNKNOWN', retryable: false }
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 408 || status >= 500
}

/** 将任意错误映射到 i18n 错误提示 key：error.<code> */
export function errorMessageKey(code: string): string {
  const known = [
    'NETWORK_ERROR',
    'TIMEOUT',
    'AUTH_INVALID',
    'AUTH_SCOPE_INSUFFICIENT',
    'FORBIDDEN',
    'NOT_FOUND',
    'RATE_LIMITED',
    'CONFLICT',
    'VALIDATION_ERROR',
    'SERVER_ERROR',
    'CANCELLED',
    'UNSUPPORTED',
    'DECRYPT_FAILED',
    'UNKNOWN',
  ]
  return `error.${known.includes(code) ? code : 'UNKNOWN'}`
}
