import type { GitResult, GitTaskProgress, GitVersionInfo, LocalFilePreview } from '@/shared/types'
import { desktopBridge, type GitRunLogPayload } from './types'
import { GiteeApiError } from '@/shared/errors'

export function onGitProgress(listener: (payload: GitTaskProgress) => void): () => void {
  const bridge = desktopBridge()
  return bridge ? bridge.onGitProgress(listener) : () => undefined
}

export function onGitLog(listener: (payload: GitRunLogPayload) => void): () => void {
  const bridge = desktopBridge()
  return bridge ? bridge.onGitLog(listener) : () => undefined
}

export async function checkGitEnvironment(gitPath: string): Promise<GitVersionInfo> {
  const bridge = desktopBridge()
  if (!bridge) {
    return {
      gitInstalled: false,
      gitPath,
      sshInstalled: false,
      error: 'LOCAL_GIT_DESKTOP_ONLY',
    }
  }
  return bridge.checkGit(gitPath)
}

export async function runGit(op: string, params: Record<string, unknown>): Promise<GitResult> {
  const bridge = desktopBridge()
  if (!bridge) {
    throw new GiteeApiError({ code: 'UNSUPPORTED', message: '本地 Git 操作仅在桌面端可用' })
  }
  return bridge.gitRun(op, params)
}

export async function cancelGitTask(taskId: string): Promise<void> {
  const bridge = desktopBridge()
  if (bridge) await bridge.gitCancel(taskId)
}

export async function chooseDirectory(title?: string, defaultPath?: string): Promise<string | null> {
  const bridge = desktopBridge()
  if (!bridge) return null
  return bridge.chooseDirectory({ title, defaultPath })
}

export async function chooseFile(title?: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null> {
  const bridge = desktopBridge()
  if (!bridge) return null
  return bridge.chooseFile({ title, filters })
}

export async function openLocalPath(path: string): Promise<void> {
  const bridge = desktopBridge()
  if (!bridge) return
  await bridge.openPath(path)
}

export async function revealLocalPath(path: string): Promise<void> {
  const bridge = desktopBridge()
  if (!bridge) return
  await bridge.showItemInFolder(path)
}

export async function pathExists(path: string): Promise<boolean> {
  const bridge = desktopBridge()
  if (!bridge) return false
  return bridge.pathExists(path)
}

export async function isDirectoryEmpty(path: string): Promise<boolean> {
  const bridge = desktopBridge()
  if (!bridge) return false
  return bridge.isDirectoryEmpty(path)
}

export async function ensureDirectory(path: string): Promise<void> {
  const bridge = desktopBridge()
  if (bridge) await bridge.ensureDir(path)
}

export interface SshTestResultView {
  ok: boolean
  output: string
  exitCode?: number | null
  errorCode?: string
  errorMessage?: string
  usedKeyPath?: string
}

export async function testSshConnection(params: {
  keyPath?: string
  keyContent?: string
  passphrase?: string
  useAgent?: boolean
  host?: string
  timeoutMs?: number
}): Promise<SshTestResultView> {
  const bridge = desktopBridge()
  if (!bridge) {
    return { ok: false, output: '', errorCode: 'UNSUPPORTED', errorMessage: 'SSH 连接测试仅在桌面端可用' }
  }
  return bridge.sshTestKey(params)
}

export async function scanSshHost(host = 'gitee.com'): Promise<{ host: string; fingerprint: string; keyType?: string; publicKey?: string; known: boolean; error?: string }> {
  const bridge = desktopBridge()
  if (!bridge) {
    return { host, fingerprint: '', known: false, error: 'UNSUPPORTED' }
  }
  return bridge.sshScanHost(host)
}

/** 将仓库相对路径（Git 使用 / 分隔）拼接到本地仓库根目录，保持当前系统分隔符 */
export function resolveLocalRepoFile(repoPath: string, relativePath: string): string {
  const sep = repoPath.includes('\\') && !repoPath.includes('/') ? '\\' : '/'
  const root = repoPath.replace(/[\\/]+$/, '')
  const rel = relativePath.replace(/^[\\/]+/, '').split(/[\\/]+/).join(sep)
  return `${root}${sep}${rel}`
}

/** 读取本地仓库文件用于内容预览（文本/图片/二进制/超限） */
export async function readLocalFilePreview(absPath: string, maxBytes?: number): Promise<LocalFilePreview> {
  const bridge = desktopBridge()
  if (!bridge?.readFilePreview) {
    throw new GiteeApiError({ code: 'UNSUPPORTED', message: '本地文件预览仅在桌面端可用' })
  }
  return bridge.readFilePreview(absPath, maxBytes)
}
