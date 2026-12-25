import type {
  DownloadProgressEvent,
  DownloadRequest,
  GitResult,
  GitTaskProgress,
  GitVersionInfo,
  LocalRepoInfo,
  LocalFilePreview,
  ThemeMode,
  LocaleCode,
} from '@/shared/types'

export type PlatformName = 'web' | 'desktop' | 'android'

export interface GitRunLogPayload {
  op: string
  args: string[]
  cwd: string
  code: number
  durationMs: number
  stdout: string
  stderr: string
  timestamp: string
  taskId?: string
}

export interface SshTestParams {
  host?: string
  user?: string
  port?: number
  keyPath?: string
  keyContent?: string
  passphrase?: string
  useAgent?: boolean
  timeoutMs?: number
}

export interface SshTestResult {
  ok: boolean
  output: string
  exitCode?: number | null
  errorCode?: string
  errorMessage?: string
  usedKeyPath?: string
}

export interface SshHostKeyInfo {
  host: string
  fingerprint: string
  keyType?: string
  publicKey?: string
  known: boolean
  error?: string
}

export interface OAuthExchangeParams {
  clientId: string
  clientSecret: string
  code: string
  redirectUri: string
}

export interface OAuthTokenResult {
  access_token: string
  token_type?: string
  scope?: string
  refresh_token?: string
  expires_in?: number
}

export interface DesktopBridge {
  readonly isDesktop: true
  getTmpDir(): Promise<string>
  getDownloadsDir(): Promise<string>
  getSystemInfo(): Promise<Record<string, string>>
  /** 同步桌面窗口标题栏/边框与背景色到指定主题；不支持的旧壳可缺省 */
  setTheme?(mode: ThemeMode): void
  /** 同步原生应用菜单语言；不支持的旧壳可缺省 */
  setLocale?(locale: LocaleCode): void
  secureGet(key: string): Promise<string | null>
  secureSet(key: string, value: string): Promise<void>
  secureDelete(key: string): Promise<void>
  secureClear(): Promise<void>
  chooseDirectory(options?: { title?: string; defaultPath?: string }): Promise<string | null>
  chooseFile(options?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>
  chooseSavePath(options: { defaultName: string; defaultDir?: string }): Promise<string | null>
  pathExists(path: string): Promise<boolean>
  isDirectoryEmpty(path: string): Promise<boolean>
  ensureDir(path: string): Promise<void>
  readTextFile(path: string, maxBytes?: number): Promise<string>
  /** 读取本地文件用于预览：自动区分文本、图片、二进制与超限；不支持的旧壳可缺省 */
  readFilePreview?(path: string, maxBytes?: number): Promise<LocalFilePreview>
  openPath(path: string): Promise<string>
  showItemInFolder(path: string): Promise<void>
  openExternal(url: string): Promise<void>
  checkGit(gitPath: string): Promise<GitVersionInfo>
  gitRun(op: string, params: Record<string, unknown>): Promise<GitResult>
  gitCancel(taskId: string): Promise<void>
  onGitProgress(listener: (payload: GitTaskProgress) => void): () => void
  onGitLog(listener: (payload: GitRunLogPayload) => void): () => void
  sshTestKey(params: SshTestParams): Promise<SshTestResult>
  sshScanHost(host: string): Promise<SshHostKeyInfo>
  downloadStart(request: DownloadRequest & { headers?: Record<string, string>; tmpDir?: string; resume?: boolean }): Promise<void>
  downloadPause(id: string): Promise<void>
  downloadResume(id: string): Promise<void>
  downloadCancel(id: string): Promise<void>
  onDownloadProgress(listener: (event: DownloadProgressEvent) => void): () => void
  showNotification(payload: { title: string; body: string }): Promise<void>
  onNotificationClick(listener: (payload: { id?: string }) => void): () => void
  saveTextFile(defaultName: string, content: string): Promise<string | null>
  oauthExchange(params: OAuthExchangeParams): Promise<OAuthTokenResult>
  encryptTextWithSafeStorage?(plain: string): Promise<string>
  decryptTextWithSafeStorage?(cipher: string): Promise<string>
}

export interface AndroidBridge {
  readonly isAndroid: true
  getSystemInfo(): Record<string, string>
  secureGet(key: string): Promise<string | null>
  secureSet(key: string, value: string): Promise<void>
  secureDelete(key: string): Promise<void>
  secureClear(): Promise<void>
  isRooted(): boolean
  isDebugging(): boolean
  setSecureFlag(enabled: boolean): void
  setSystemBars?(dark: boolean): void
  shareText(text: string): void
  shareFile(path: string, mime: string): boolean
  openFile(path: string): boolean
  requestNotificationPermission?(): void
  getDownloadDir(): string
  openDownloadDir?(): boolean
  beginDownloadFile?(id: string, fileName: string, mimeType: string): string
  writeDownloadChunk?(id: string, base64: string): boolean
  finishDownloadFile?(id: string): string
  cancelDownloadFile?(id: string): void
  chooseDirectory?(): Promise<string | null>
}

export function desktopBridge(): DesktopBridge | null {
  if (typeof window === 'undefined') return null
  return window.giteeMateDesktop ?? null
}

export function androidBridge(): AndroidBridge | null {
  if (typeof window === 'undefined') return null
  return window.giteeMateAndroid ?? null
}

export function getPlatform(): PlatformName {
  if (desktopBridge()) return 'desktop'
  if (androidBridge()) return 'android'
  return 'web'
}

export function isDesktop(): boolean {
  return getPlatform() === 'desktop'
}

export function isAndroid(): boolean {
  return getPlatform() === 'android'
}
