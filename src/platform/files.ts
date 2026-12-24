import { desktopBridge } from './types'
import { sanitizeFileName } from '@/shared/redact'

/** 保存文本文件：桌面端弹系统保存对话框写入磁盘；Web 端触发浏览器下载。返回保存路径或文件名（取消返回 null） */
export async function saveTextFile(defaultName: string, content: string, mime = 'application/json'): Promise<string | null> {
  const bridge = desktopBridge()
  if (bridge) {
    return bridge.saveTextFile(sanitizeFileName(defaultName), content)
  }
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = sanitizeFileName(defaultName)
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 20_000)
  return anchor.download
}

export async function saveBinaryFile(defaultName: string, data: Blob | ArrayBuffer | Uint8Array, mime = 'application/octet-stream'): Promise<string | null> {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime })
  const url = URL.createObjectURL(blob)
  const name = sanitizeFileName(defaultName)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 20_000)
  return name
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return
  const bridge = desktopBridge()
  if (bridge) {
    await bridge.openExternal(url)
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}
