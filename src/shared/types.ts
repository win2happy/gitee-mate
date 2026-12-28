/** 应用内部统一模型。Gitee 原始 DTO 在 api/mappers.ts 中转换。 */

export type AccountStatus =
  | 'active'
  | 'invalid'
  | 'scope_insufficient'
  | 'rate_limited'
  | 'network_error'
  | 'unknown'

export interface Account {
  id: string
  login: string
  name?: string
  avatarUrl?: string
  email?: string
  htmlUrl?: string
  scopes: string[]
  status: AccountStatus
  statusMessage?: string
  lastVerifiedAt?: string
  createdAt: string
  updatedAt: string
  /** 本地别名，用于区分同名/相似账号 */
  note?: string
  /** 账号分组：个人、工作、客户、组织等 */
  group?: string
  /** 仓库默认排序字段 */
  defaultRepoSort?: RepoSortField
  /** 该账号的缓存过期时间（分钟），为空时使用全局策略 */
  cacheTtlMinutes?: number
  /** 令牌传输方式：header（Authorization: token）或 query（access_token 参数） */
  authMode: 'header' | 'query'
  /** 最近一次校验时观测到的限流剩余次数（若接口返回） */
  rateLimitRemaining?: number
  /** 令牌是否已保存（删除凭据后为 false，但保留脱敏账号配置） */
  hasToken?: boolean
}

export interface RateLimitInfo {
  limit?: number
  remaining?: number
  resetAt?: number
  source: 'header' | 'unknown'
}

export interface GiteeUserBasic {
  id?: number
  login: string
  name?: string
  avatarUrl?: string
  htmlUrl?: string
}

export interface RepoPermission {
  admin: boolean
  push: boolean
  pull: boolean
}

export type RepoSortField = 'updated' | 'created' | 'pushed' | 'full_name' | 'stargazers_count' | 'forks_count'
export type SortDirection = 'asc' | 'desc'

export interface Repo {
  id: number
  accountId?: string
  owner: string
  name: string
  fullName: string
  humanName?: string
  description?: string
  htmlUrl: string
  sshUrl?: string
  cloneUrl: string
  defaultBranch: string
  language?: string
  license?: string
  private: boolean
  fork: boolean
  archived: boolean
  organization?: string
  namespaceType?: string
  starCount?: number
  forkCount?: number
  openIssuesCount?: number
  watcherCount?: number
  pushedAt?: string
  updatedAt?: string
  createdAt?: string
  permission?: RepoPermission
  parent?: { fullName: string; htmlUrl?: string; defaultBranch?: string }
  homepage?: string
  watched?: boolean
  stared?: boolean
  relation?: string
  hasIssues?: boolean
  pullRequestsEnabled?: boolean
  rawKeys?: string[]
}

export interface Branch {
  name: string
  commitSha: string
  commitMessage?: string
  commitDate?: string
  authorName?: string
  protected: boolean
  default: boolean
  htmlUrl?: string
}

export interface Tag {
  name: string
  commitSha: string
  message?: string
  createdAt?: string
  taggerName?: string
  htmlUrl?: string
}

export interface CommitStats {
  additions: number
  deletions: number
  total: number
}

export interface CommitFile {
  filename: string
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unknown'
  additions: number
  deletions: number
  patch?: string
  rawUrl?: string
  blobUrl?: string
  previousFilename?: string
}

export interface Commit {
  sha: string
  accountId?: string
  repoFullName?: string
  message: string
  authorName: string
  authorEmail?: string
  authoredAt?: string
  committedAt?: string
  committerName?: string
  committerEmail?: string
  parentShas: string[]
  htmlUrl?: string
  stats?: CommitStats
  files?: CommitFile[]
}

export interface RepoContent {
  name: string
  path: string
  sha: string
  type: 'file' | 'dir' | 'symlink' | 'submodule' | string
  size?: number
  htmlUrl?: string
  downloadUrl?: string
  content?: string
  encoding?: string
  url?: string
}

export interface Label {
  name: string
  color: string
  description?: string
}

export interface Milestone {
  id?: number
  number: number
  title: string
  description?: string
  state?: string
  dueOn?: string
  htmlUrl?: string
  openIssues?: number
  closedIssues?: number
}

export interface Issue {
  id: number
  /** Gitee Issue 的唯一标识，形如 I9ABC123（字符串） */
  number: string
  repoFullName: string
  title: string
  body: string
  state: 'open' | 'closed' | 'progressed' | 'rejected' | string
  stateRaw?: string
  stateTitle?: string
  author: GiteeUserBasic
  labels: Label[]
  assignees: GiteeUserBasic[]
  assignee?: GiteeUserBasic | null
  milestone?: Milestone | null
  collaborators?: GiteeUserBasic[]
  commentCount: number
  createdAt: string
  updatedAt: string
  closedAt?: string
  finishedAt?: string
  htmlUrl: string
  pullRequest?: { url?: string; htmlUrl?: string; number?: number } | null
  issueType?: string
  priority?: string
}

export interface IssueComment {
  id: number
  body: string
  user: GiteeUserBasic
  createdAt: string
  updatedAt?: string
  htmlUrl?: string
}

export type PullState = 'open' | 'closed' | 'merged'

export interface PullRequest {
  id: number
  number: number
  repoFullName: string
  title: string
  body: string
  state: PullState
  draft: boolean
  sourceBranch: string
  targetBranch: string
  sourceRepo?: string
  targetRepo?: string
  headSha?: string
  baseSha?: string
  author: GiteeUserBasic
  assignees: Array<GiteeUserBasic & { accepted?: boolean }>
  testers: Array<GiteeUserBasic & { accepted?: boolean }>
  reviewers?: Array<GiteeUserBasic & { accepted?: boolean }>
  labels: Label[]
  milestone?: Milestone | null
  mergeable: boolean | null
  canMergeCheck?: boolean | null
  mergeState?: string
  commentCount?: number
  createdAt: string
  updatedAt: string
  mergedAt?: string
  closedAt?: string
  htmlUrl: string
  diffUrl?: string
  patchUrl?: string
  pruneBranch?: boolean
  refPullRequests?: Array<{ number: number; title: string; state: string }>
}

export interface PrFile {
  sha?: string
  filename: string
  status: string
  additions: number
  deletions: number
  patch?: string
  rawUrl?: string
  blobUrl?: string
}

export interface PrComment {
  id: number
  body: string
  user: GiteeUserBasic
  createdAt: string
  updatedAt?: string
  path?: string
  position?: number
  newLine?: number
  commitId?: string
  commentType?: string
  resolved?: boolean
  inReplyToId?: number
  htmlUrl?: string
}

export interface PrOperateLog {
  id?: number
  action?: string
  content?: string
  user?: GiteeUserBasic
  createdAt?: string
  raw?: Record<string, unknown>
}

export interface CheckRun {
  id: number
  name: string
  headSha: string
  status: string
  conclusion?: string | null
  htmlUrl?: string
  detailsUrl?: string
  startedAt?: string
  completedAt?: string
}

export interface ReleaseAsset {
  id: number
  name: string
  size: number
  downloadCount?: number
  browserDownloadUrl?: string
  contentType?: string
  uploader?: GiteeUserBasic
  expiresAt?: string
}

export interface Release {
  id: number
  repoFullName: string
  tagName: string
  name: string
  body: string
  draft: boolean
  prerelease: boolean
  targetCommitish?: string
  author: GiteeUserBasic
  createdAt: string
  publishedAt?: string
  assets: ReleaseAsset[]
  htmlUrl?: string
}

export interface SshKey {
  id: number
  title: string
  key: string
  fingerprint?: string
  createdAt?: string
  usageType?: string
  htmlUrl?: string
}

export interface Collaborator {
  login: string
  name?: string
  avatarUrl?: string
  htmlUrl?: string
  permission?: string
  joinedAt?: string
  rawPermission?: string
}

export interface Webhook {
  id: number
  url: string
  title?: string
  createdAt?: string
  pushEvents: boolean
  tagPushEvents: boolean
  issuesEvents: boolean
  noteEvents: boolean
  mergeRequestsEvents: boolean
  result?: string | null
  resultCode?: number | null
  encryptionType?: number
}

export interface NotificationItem {
  id: string
  accountId: string
  type: 'issue' | 'pull_request' | 'comment' | 'mention' | 'release' | 'other'
  rawType?: string
  title: string
  content?: string
  repoFullName?: string
  number?: number
  /** Issue 的唯一标识（形如 I9ABC123），用于跳转 */
  issueIdent?: string
  unread: boolean
  mute?: boolean
  createdAt?: string
  updatedAt?: string
  htmlUrl?: string
  actor?: GiteeUserBasic
}

export interface SearchRepoResult {
  id: number
  fullName: string
  owner: string
  name: string
  description?: string
  htmlUrl: string
  language?: string
  starCount?: number
  forkCount?: number
  private?: boolean
  fork?: boolean
  updatedAt?: string
}

export interface SearchIssueResult {
  id: number
  number: string | number
  repoFullName: string
  title: string
  state: string
  isPullRequest: boolean
  htmlUrl: string
  author?: GiteeUserBasic
  labels?: Label[]
  updatedAt?: string
  createdAt?: string
}

export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'success' | 'failed' | 'canceled'

export interface DownloadTask {
  id: string
  accountId?: string
  repoFullName?: string
  sourceType: 'release-asset' | 'file' | 'archive' | 'unknown'
  url: string
  fileName: string
  targetPath: string
  tmpDir?: string
  downloadedBytes: number
  totalBytes?: number
  status: DownloadStatus
  supportsRange: boolean
  contentType?: string
  errorCode?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
  completedAt?: string
  checksum?: string
  version?: string
  displayName?: string
  needsAuth?: boolean
  risky?: boolean
  speed?: number
  etaSeconds?: number
  via?: 'desktop' | 'web' | 'android'
}

export interface DownloadRequest {
  id: string
  url: string
  fileName: string
  targetPath?: string
  accountId?: string
  repoFullName?: string
  sourceType: DownloadTask['sourceType']
  version?: string
  displayName?: string
  needsAuth?: boolean
  auth?: { token: string; mode: 'header' | 'query'; login?: string }
  /** 是否明确指定保存路径（用户选定或全局下载目录） */
  explicitPath?: boolean
}

export interface DownloadProgressEvent {
  id: string
  downloadedBytes: number
  totalBytes?: number
  speed?: number
  etaSeconds?: number
  supportsRange?: boolean
  contentType?: string
  status?: 'downloading' | 'paused' | 'success' | 'failed' | 'canceled'
  path?: string
  checksum?: string
  errorCode?: string
  errorMessage?: string
}

export interface LocalRepo {
  id: string
  accountId: string
  repoFullName: string
  localPath: string
  remoteUrl?: string
  sshUrl?: string
  defaultBranch?: string
  currentBranch?: string
  lastOpenedAt?: string
  linkedAt: string
  gitVersion?: string
  userName?: string
  userEmail?: string
}

export type GitRepoOperation = '' | 'merge' | 'rebase' | 'cherry-pick' | 'revert'

export interface LocalGitStatus {
  branch: string
  detached: boolean
  /** 当前进行中的多步 Git 操作（合并/变基/拣选/撤销） */
  operation?: GitRepoOperation
  upstream?: string
  ahead: number
  behind: number
  staged: number
  modified: number
  untracked: number
  conflicted: number
  dirty: boolean
  files: GitFileStatus[]
  fetchedAt?: string
}

export interface GitFileStatus {
  path: string
  origPath?: string
  indexStatus: string
  workStatus: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
  conflicted: boolean
  label: 'conflicted' | 'staged' | 'modified' | 'untracked' | 'deleted' | 'renamed' | 'added' | 'other'
}

export interface GitBranch {
  name: string
  current: boolean
  commitSha: string
  upstream?: string
  subject?: string
}

export interface GitTag {
  name: string
  sha: string
  date?: string
  subject?: string
  annotated: boolean
}

export interface GitRemoteBranch {
  name: string
  localName: string
  sha: string
  subject?: string
}

export interface GitCommitFilter {
  path?: string
  author?: string
  keyword?: string
}

export interface GitBlameLine {
  sha: string
  line: number
  author: string
  time?: number
  summary?: string
  content: string
}

export interface GitBlameResult {
  file: string
  rev?: string
  lines: GitBlameLine[]
  truncated?: boolean
}

export interface GitIgnoreResult {
  pattern: string
  file: string
  added: boolean
}

export interface GitStash {
  /** stash@{n} 形式的引用 */
  ref: string
  sha: string
  date?: string
  message: string
}

export interface GitStashFile {
  path: string
  /** 变更类型（M/A/D/R100 等，来自 git stash show --name-status） */
  status: string
  origPath?: string
}

export interface GitCommit {
  sha: string
  parents: string[]
  authorName: string
  authorEmail?: string
  date?: string
  refs?: string
  subject: string
  /** 是否已包含在当前分支的 upstream 中（无 upstream 或超出远端时为 false） */
  pushed?: boolean
}

export interface GitResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
  durationMs: number
  canceled?: boolean
  timedOut?: boolean
  command?: string
  cwd?: string
}

export interface GitVersionInfo {
  gitInstalled: boolean
  gitVersion?: string
  gitPath: string
  sshInstalled: boolean
  sshVersion?: string
  error?: string
}

export interface GitTaskProgress {
  taskId: string
  stream: 'stdout' | 'stderr'
  text: string
}

export interface LocalFilePreview {
  /** text：UTF-8 文本；image：图片 data URL；binary：二进制不可预览；too-large：超出预览大小上限 */
  kind: 'text' | 'image' | 'binary' | 'too-large'
  size: number
  mime?: string
  text?: string
  dataUrl?: string
  limit?: number
}

export interface LocalRepoInfo {
  path: string
  remoteUrl?: string
  branch?: string
  detached?: boolean
  userName?: string
  userEmail?: string
}

export interface LogEntry {
  id?: number
  timestamp: string
  level: 'debug' | 'info' | 'warn' | 'error'
  type: 'operation' | 'network' | 'git'
  module: string
  accountId?: string
  accountAlias?: string
  action: string
  result: 'success' | 'failed' | 'canceled'
  durationMs?: number
  errorCode?: string
  message: string
  context?: Record<string, unknown>
  meta?: Record<string, unknown>
}

export interface FavoriteEntry {
  id: string
  accountId: string
  repoFullName: string
  group: string
  repo?: Repo
  createdAt: string
}

/** 收藏的仓库内文件或文件夹，用于快捷打开 */
export interface FileFavoriteEntry {
  id: string
  accountId: string
  repoFullName: string
  /** 仓库内相对路径，不含首尾斜杠 */
  path: string
  /** 文件名或文件夹名 */
  name: string
  kind: 'file' | 'dir'
  /** 收藏时所在的分支/引用；为空表示仓库默认分支 */
  ref?: string
  createdAt: string
}

export interface RecentRepoEntry {
  id: string
  accountId: string
  repoFullName: string
  repo?: Repo
  visitedAt: string
}

export interface SearchHistoryEntry {
  id?: number
  accountId: string
  keyword: string
  scope: string
  createdAt: string
}

export type ThemeMode = 'light' | 'dark' | 'system'
export type LocaleCode = 'zh-CN' | 'en-US'

export interface LockSettings {
  enabled: boolean
  mode: 'pin' | 'password'
  salt: string
  hash: string
  autoLock: 'background' | 'minutes' | 'manual'
  timeoutMinutes: number
}

export interface NotificationPrefs {
  desktopEnabled: boolean
  dnd: boolean
  pollSeconds: number
  events: {
    issue: boolean
    pull_request: boolean
    comment: boolean
    mention: boolean
    release: boolean
    other: boolean
  }
  accountOverrides: Record<string, boolean>
}

export interface Settings {
  theme: ThemeMode
  locale: LocaleCode
  pageSize: number
  density: 'compact' | 'comfortable'
  fontSize: 'small' | 'medium' | 'large'
  sidebarCollapsed: boolean
  /** 多标签页模式：默认 false（单标签页打开） */
  multiTab: boolean
  cacheTtlMinutes: number
  notificationPrefs: NotificationPrefs
  downloadDir: string
  askDownloadPath: boolean
  concurrentDownloads: number
  autoResumeDownloads: boolean
  defaultDedupeDownloads: boolean
  gitPath: string
  sshKeyPath: string
  sshPassphraseSaved: boolean
  gitProxy: string
  sshKnownHosts: Record<string, string>
  lock: LockSettings
  privacyMode: boolean
  secureScreen: boolean
  keepLocalRepoOnDelete: boolean
  includeRepoNamesInDiagnostics: boolean
  logRetentionMax: number
  defaultSearchScope: 'public' | 'local'
  lastRepoSort?: RepoSortField
  lastRepoDirection?: SortDirection
}

export interface BackupMeta {
  app: 'GiteeMate'
  version: string
  exportedAt: string
  kind: 'config' | 'encrypted'
  includesCredentials: boolean
}

export interface BackupPayload {
  meta: BackupMeta
  accounts: Array<Account & { token?: string }>
  settings: Partial<Settings>
  favorites: FavoriteEntry[]
  fileFavorites?: FileFavoriteEntry[]
  recentRepos: RecentRepoEntry[]
  searchHistory: SearchHistoryEntry[]
  localRepos: LocalRepo[]
  webhookDrafts?: never
}

export interface EncryptedEnvelope {
  format: 'gitee-mate-backup'
  version: 1
  alg: 'AES-GCM'
  kdf: 'PBKDF2-SHA256'
  iterations: number
  salt: string
  iv: string
  ciphertext: string
  meta: Pick<BackupMeta, 'exportedAt' | 'version'>
}

export interface PullListQuery {
  state?: string
  head?: string
  base?: string
  author?: string
  labels?: string
  since?: string
  sort?: string
  direction?: SortDirection
  page?: number
  perPage?: number
}

export interface IssueListQuery {
  state?: string
  labels?: string
  assignee?: string
  creator?: string
  milestone?: string
  since?: string
  q?: string
  sort?: string
  direction?: SortDirection
  page?: number
  perPage?: number
}

export interface CommitListQuery {
  sha?: string
  path?: string
  author?: string
  since?: string
  until?: string
  page?: number
  perPage?: number
}

export interface RateLimitState {
  remaining?: number
  limit?: number
  resetAt?: number
  updatedAt: number
}
