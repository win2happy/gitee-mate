import type { DownloadProgressEvent, DownloadRequest, DownloadTask } from '@/shared/types'
import { androidBridge, desktopBridge, isAndroid } from './types'
import { sanitizeFileName } from '@/shared/redact'

export interface DownloadHandlers {
  onProgress?: (event: DownloadProgressEvent) => void
  onDone?: (event: DownloadProgressEvent) => void
  onError?: (event: DownloadProgressEvent) => void
  onPaused?: (event: DownloadProgressEvent) => void
}

export interface StartDownloadPayload extends DownloadRequest {
  headers?: Record<string, string>
  tmpDir?: string
  resume?: boolean
}

const webControllers = new Map<string, AbortController>()
const webDownloaded = new Set<string>()

/** 订阅桌面端主进程的下载进度事件 */
export function onDesktopDownloadProgress(listener: (event: DownloadProgressEvent) => void): () => void {
  const bridge = desktopBridge()
  if (!bridge) return () => undefined
  return bridge.onDownloadProgress(listener)
}

/** 组装下载请求：把账号令牌转换为 Authorization 头或 access_token 查询参数（只在内存中使用，不落盘） */
export function buildAuthenticatedDownloadUrl(url: string, auth?: DownloadRequest['auth']): { url: string; headers: Record<string, string> } {
  if (!auth?.token) return { url, headers: {} }
  if (auth.mode === 'query') {
    try {
      const parsed = new URL(url)
      parsed.searchParams.set('access_token', auth.token)
      return { url: parsed.toString(), headers: {} }
    } catch {
      return { url, headers: {} }
    }
  }
  return { url, headers: { Authorization: `token ${auth.token}` } }
}

function defaultFileName(url: string, fallback = 'download.bin'): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'data:') return fallback
    const segment = parsed.pathname.split('/').filter(Boolean).pop()
    return segment ? decodeURIComponent(segment) : fallback
  } catch {
    return fallback
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    let part = ''
    for (let j = 0; j < slice.length; j++) part += String.fromCharCode(slice[j])
    binary += part
  }
  return btoa(binary)
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const blobUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = blobUrl
  anchor.download = sanitizeFileName(fileName)
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000)
}

function parseTotalFromRange(contentRange: string | null): number | undefined {
  if (!contentRange) return undefined
  const m = contentRange.match(/\/(\d+)$/)
  return m ? Number(m[1]) : undefined
}

async function startWebDownload(payload: StartDownloadPayload, handlers: DownloadHandlers): Promise<void> {
  const controller = new AbortController()
  webControllers.set(payload.id, controller)
  let downloadedBytes = 0
  let totalBytes: number | undefined
  const startedAt = Date.now()
  let lastTick = startedAt
  let lastBytes = 0
  let speed = 0
  const android = androidBridge()
  const canNativeSave = !!(android?.beginDownloadFile && android.writeDownloadChunk && android.finishDownloadFile)
  let nativeStarted = false
  const abortNative = () => {
    if (!nativeStarted) return
    nativeStarted = false
    try {
      android?.cancelDownloadFile?.(payload.id)
    } catch {
      // ignore
    }
  }
  try {
    const authed = buildAuthenticatedDownloadUrl(payload.url, payload.auth)
    const response = await fetch(authed.url, {
      method: 'GET',
      headers: authed.headers,
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'follow',
    })
    if (!response.ok) {
      const code = response.status === 401 ? 'AUTH_INVALID' : response.status === 404 ? 'NOT_FOUND' : response.status === 403 ? 'FORBIDDEN' : `HTTP_${response.status}`
      handlers.onError?.({ id: payload.id, downloadedBytes: 0, status: 'failed', errorCode: code, errorMessage: `HTTP ${response.status} ${response.statusText}` })
      return
    }
    totalBytes = Number(response.headers.get('content-length') ?? '') || parseTotalFromRange(response.headers.get('content-range'))
    const contentType = response.headers.get('content-type') ?? undefined
    const fileName = sanitizeFileName(payload.fileName || extractFileName(response.headers.get('content-disposition')) || defaultFileName(payload.url))
    const supportsRange = (response.headers.get('accept-ranges') ?? '').toLowerCase() === 'bytes' || response.status === 206
    handlers.onProgress?.({ id: payload.id, downloadedBytes: 0, totalBytes, status: 'downloading', contentType, supportsRange })
    if (canNativeSave) {
      const startedPath = android!.beginDownloadFile!(payload.id, fileName, contentType ?? 'application/octet-stream')
      if (!startedPath) {
        handlers.onError?.({
          id: payload.id,
          downloadedBytes: 0,
          totalBytes,
          status: 'failed',
          errorCode: 'STORAGE_ERROR',
          errorMessage: '无法在下载目录创建文件',
        })
        return
      }
      nativeStarted = true
    }
    const finishNative = (): string | null => {
      const finalPath = android?.finishDownloadFile?.(payload.id) || ''
      nativeStarted = false
      if (!finalPath) return null
      return finalPath
    }
    if (!response.body) {
      const blob = await response.blob()
      downloadedBytes = blob.size
      totalBytes = blob.size
      if (nativeStarted) {
        const buffer = new Uint8Array(await blob.arrayBuffer())
        const partSize = 256 * 1024
        for (let i = 0; i < buffer.length; i += partSize) {
          const part = buffer.subarray(i, i + partSize)
          if (!android!.writeDownloadChunk!(payload.id, bytesToBase64(part))) throw new Error('保存文件失败')
        }
        const finalPath = finishNative()
        if (!finalPath) throw new Error('保存文件失败')
        webDownloaded.add(payload.id)
        handlers.onDone?.({ id: payload.id, downloadedBytes, totalBytes, status: 'success', path: finalPath, contentType, supportsRange })
        return
      }
      triggerBlobDownload(blob, fileName)
      webDownloaded.add(payload.id)
      handlers.onDone?.({ id: payload.id, downloadedBytes, totalBytes, status: 'success', path: fileName, contentType, supportsRange })
      return
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        if (nativeStarted) {
          if (!android!.writeDownloadChunk!(payload.id, bytesToBase64(value))) throw new Error('保存文件失败')
        } else {
          chunks.push(value)
        }
        downloadedBytes += value.length
        const now = Date.now()
        if (now - lastTick >= 400) {
          speed = (downloadedBytes - lastBytes) / ((now - lastTick) / 1000)
          lastTick = now
          lastBytes = downloadedBytes
          handlers.onProgress?.({
            id: payload.id,
            downloadedBytes,
            totalBytes,
            speed,
            etaSeconds: totalBytes && speed > 0 ? Math.max(0, (totalBytes - downloadedBytes) / speed) : undefined,
            status: 'downloading',
            contentType,
            supportsRange,
          })
        }
      }
    }
    if (nativeStarted) {
      const finalPath = finishNative()
      if (!finalPath) throw new Error('保存文件失败')
      webDownloaded.add(payload.id)
      handlers.onDone?.({
        id: payload.id,
        downloadedBytes,
        totalBytes: totalBytes ?? downloadedBytes,
        status: 'success',
        path: finalPath,
        contentType,
        supportsRange,
      })
      return
    }
    const blob = new Blob(chunks as BlobPart[], { type: contentType ?? 'application/octet-stream' })
    triggerBlobDownload(blob, fileName)
    webDownloaded.add(payload.id)
    handlers.onDone?.({
      id: payload.id,
      downloadedBytes: blob.size,
      totalBytes: blob.size,
      status: 'success',
      path: fileName,
      contentType,
      supportsRange,
    })
  } catch (error) {
    abortNative()
    if ((error as { name?: string })?.name === 'AbortError') {
      handlers.onPaused?.({ id: payload.id, downloadedBytes, totalBytes, status: 'canceled', errorCode: 'CANCELLED', errorMessage: 'canceled' })
    } else {
      handlers.onError?.({
        id: payload.id,
        downloadedBytes,
        totalBytes,
        status: 'failed',
        errorCode: 'NETWORK_ERROR',
        errorMessage: error instanceof Error ? error.message : String(error),
      })
    }
  } finally {
    abortNative()
    webControllers.delete(payload.id)
  }
}

function extractFileName(contentDisposition: string | null): string | undefined {
  if (!contentDisposition) return undefined
  const star = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch {
      // ignore
    }
  }
  const plain = contentDisposition.match(/filename="?([^";]+)"?/i)
  return plain ? plain[1].trim() : undefined
}

/** 启动下载。桌面端走主进程（支持 Range 断点续传、磁盘检查、SHA-256 校验）；Web 端使用 fetch 流 + Blob。 */
export async function startDownload(payload: StartDownloadPayload, handlers: DownloadHandlers = {}): Promise<void> {
  if (desktopBridge()) {
    const bridge = desktopBridge()!
    await bridge.downloadStart({
      ...payload,
      headers: payload.headers ?? {},
      targetPath: payload.targetPath ?? payload.fileName,
      tmpDir: payload.tmpDir,
      resume: payload.resume,
    })
    return
  }
  // Android WebView 壳复用 Web 下载；如需原生分享由壳拦截 blob 或通过 bridge 另行处理
  void isAndroid()
  await startWebDownload(payload, handlers)
}

export async function pauseDownload(task: DownloadTask): Promise<void> {
  if (desktopBridge()) {
    await desktopBridge()!.downloadPause(task.id)
    return
  }
  const controller = webControllers.get(task.id)
  if (controller) {
    controller.abort()
  } else {
    throw new Error('当前任务未在下载')
  }
}

export async function resumeDownload(task: DownloadTask, payload: StartDownloadPayload, handlers: DownloadHandlers = {}): Promise<void> {
  if (desktopBridge()) {
    await desktopBridge()!.downloadStart({
      ...payload,
      id: task.id,
      targetPath: task.targetPath,
      headers: payload.headers ?? {},
      resume: true,
    })
    return
  }
  await startWebDownload({ ...payload, id: task.id }, handlers)
}

export async function cancelDownload(taskId: string): Promise<void> {
  if (desktopBridge()) {
    await desktopBridge()!.downloadCancel(taskId)
    return
  }
  const controller = webControllers.get(taskId)
  if (controller) controller.abort()
}

export async function retryDownload(task: DownloadTask, payload: StartDownloadPayload, handlers: DownloadHandlers = {}): Promise<void> {
  if (desktopBridge()) {
    await desktopBridge()!.downloadStart({
      ...payload,
      id: task.id,
      targetPath: task.targetPath,
      headers: payload.headers ?? {},
      resume: task.supportsRange,
    })
    return
  }
  await startWebDownload({ ...payload, id: task.id }, handlers)
}

export async function pickTargetPath(fileName: string, defaultDir?: string): Promise<string | null> {
  const bridge = desktopBridge()
  if (!bridge) return fileName
  return bridge.chooseSavePath({ defaultName: sanitizeFileName(fileName), defaultDir })
}

export async function getDefaultDownloadDir(): Promise<string> {
  const bridge = desktopBridge()
  if (!bridge) return ''
  return bridge.getDownloadsDir()
}

export function isWebDownloadActive(taskId: string): boolean {
  return webControllers.has(taskId) || webDownloaded.has(taskId)
}

export type { DownloadProgressEvent }
