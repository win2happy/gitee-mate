export interface NetworkLogPayload {
  timestamp: string
  method: string
  path: string
  status?: number
  durationMs: number
  retries: number
  errorCode?: string
  level: 'debug' | 'info' | 'warn' | 'error'
  accountId?: string
  action?: string
}

type NetworkLogSink = (payload: NetworkLogPayload) => void

let sink: NetworkLogSink | null = null

export function setNetworkLogSink(fn: NetworkLogSink | null): void {
  sink = fn
}

export function emitNetworkLog(payload: NetworkLogPayload): void {
  try {
    sink?.(payload)
  } catch {
    // 日志失败不能影响主流程
  }
}
