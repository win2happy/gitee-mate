import { apiRequest, apiRequestWithMeta } from './client'
import { normalizeGiteeAssetUrl } from '@/shared/url'
import type { AuthContext } from './client'
import {
  mapBranch,
  mapCheckRun,
  mapCollaborator,
  mapCommit,
  mapContent,
  mapIssue,
  mapIssueComment,
  mapLabel,
  mapMilestone,
  mapNotification,
  mapPrComment,
  mapPrFile,
  mapPull,
  mapRelease,
  mapReleaseAsset,
  mapRepo,
  mapSearchIssue,
  mapSearchRepo,
  mapSshKey,
  mapTag,
  mapUser,
  mapWebhook,
  asArray,
  asRecord,
  webRepoUrl,
} from './mappers'
import { GiteeApiError } from '@/shared/errors'
import { encodeBase64Utf8 } from '@/shared/format'
import type {
  Branch,
  CheckRun,
  Collaborator,
  Commit,
  GiteeUserBasic,
  Issue,
  IssueComment,
  IssueListQuery,
  Label,
  Milestone,
  NotificationItem,
  PrComment,
  PrFile,
  PrOperateLog,
  PullRequest,
  Release,
  ReleaseAsset,
  Repo,
  RepoContent,
  SearchIssueResult,
  SearchRepoResult,
  SshKey,
  Tag,
  Webhook,
  RateLimitInfo,
  SortDirection,
} from '@/shared/types'

export interface ListResult<T> {
  items: T[]
  total?: number
  hasMore: boolean
}

function enc(value: string | number): string {
  return encodeURIComponent(String(value))
}

function encodePath(path: string): string {
  return path
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/')
}

function toList<T = Record<string, any>>(data: unknown, keys: string[] = ['items', 'list', 'values', 'data']): { items: T[]; total?: number } {
  if (Array.isArray(data)) return { items: data as T[] }
  const obj = asRecord(data)
  for (const key of keys) {
    if (Array.isArray(obj[key])) {
      const total = typeof obj.total_count === 'number' ? obj.total_count : typeof obj.total === 'number' ? obj.total : undefined
      return { items: obj[key] as T[], total }
    }
  }
  if (Array.isArray(obj.check_runs)) return { items: obj.check_runs as T[] }
  return { items: [] }
}

function hasMoreFrom(items: unknown[], perPage: number, total?: number): boolean {
  if (typeof total === 'number') return items.length < total && items.length >= perPage
  return items.length >= perPage
}

/* ============================== 账号 / 用户 ============================== */

export interface ValidatedUser {
  login: string
  name?: string
  avatarUrl?: string
  email?: string
  htmlUrl?: string
  scopes: string[]
  rateLimit: RateLimitInfo
  raw: Record<string, any>
}

export async function validateToken(token: string, signal?: AbortSignal): Promise<ValidatedUser> {
  const auth: AuthContext = { accountId: '__token_check__', token, authMode: 'header' }
  const result = await apiRequestWithMeta<Record<string, any>>('__token_check__', {
    path: '/user',
    overrideAuth: auth,
    signal,
    retries: 0,
    logAction: 'account.validate',
  })
  const raw = asRecord(result.data)
  const scopeHeader =
    result.meta.headers.get('x-oauth-scopes') ||
    result.meta.headers.get('x-accepted-oauth-scopes') ||
    result.meta.headers.get('x-gitee-scopes') ||
    ''
  const scopes = scopeHeader
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return {
    login: String(raw.login ?? ''),
    name: raw.name ? String(raw.name) : undefined,
    avatarUrl: normalizeGiteeAssetUrl(raw.avatar_url),
    email: raw.email ? String(raw.email) : undefined,
    htmlUrl: raw.html_url ? String(raw.html_url) : `https://gitee.com/${raw.login ?? ''}`,
    scopes,
    rateLimit: result.meta.rateLimit,
    raw,
  }
}

export async function fetchUser(accountId: string): Promise<GiteeUserBasic> {
  const result = await apiRequestWithMeta<Record<string, any>>(accountId, { path: '/user', retries: 0, logAction: 'user.me' })
  return mapUser(result.data)
}

/* ============================== 仓库 ============================== */

export interface RepoListParams {
  visibility?: 'all' | 'public' | 'private'
  affiliation?: string
  type?: string
  sort?: string
  direction?: SortDirection
  q?: string
  page?: number
  perPage?: number
}

export async function fetchUserRepos(accountId: string, params: RepoListParams = {}, signal?: AbortSignal): Promise<ListResult<Repo>> {
  const data = await apiRequest<unknown>(accountId, {
    path: '/user/repos',
    query: {
      visibility: params.visibility,
      affiliation: params.affiliation,
      type: params.type,
      sort: params.sort,
      direction: params.direction,
      q: params.q,
      page: params.page ?? 1,
      per_page: params.perPage ?? 20,
    },
    signal,
    logAction: 'repo.list',
  })
  const list = toList(data)
  return { items: list.items.map((r) => mapRepo(r, accountId)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

/** 统计当前账号可访问的仓库总数：优先读取列表响应头的 total_count，缺失时分页累加 */
export async function fetchRepoTotal(accountId: string): Promise<number> {
  const first = await apiRequestWithMeta<unknown>(accountId, {
    path: '/user/repos',
    query: { page: 1, per_page: 1 },
    logAction: 'repo.count',
  })
  for (const name of ['total_count', 'x-total-count', 'x-total']) {
    const raw = first.meta.headers.get(name)
    if (raw !== null && raw !== '') {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed >= 0) return parsed
    }
  }
  const firstList = toList(first.data)
  if (typeof firstList.total === 'number') return firstList.total
  let total = 0
  for (let page = 1; page <= 50; page++) {
    const data = await apiRequest<unknown>(accountId, {
      path: '/user/repos',
      query: { page, per_page: 100 },
      logAction: 'repo.count',
    })
    const items = toList(data).items
    total += items.length
    if (items.length < 100) break
  }
  return total
}

export async function fetchOrgRepos(accountId: string, org: string, params: { page?: number; perPage?: number; type?: string } = {}, signal?: AbortSignal): Promise<ListResult<Repo>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/orgs/${enc(org)}/repos`,
    query: { type: params.type, page: params.page ?? 1, per_page: params.perPage ?? 20 },
    signal,
    logAction: 'repo.listOrg',
  })
  const list = toList(data)
  return { items: list.items.map((r) => mapRepo(r, accountId)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

export async function fetchUserOrgs(accountId: string): Promise<Array<{ login: string; name?: string; avatarUrl?: string }>> {
  const data = await apiRequest<unknown>(accountId, { path: '/user/orgs', query: { per_page: 100 }, logAction: 'org.list' })
  return toList(data).items.map((o) => {
    const r = asRecord(o)
    return { login: String(r.login ?? r.path ?? r.name ?? ''), name: r.name ? String(r.name) : undefined, avatarUrl: normalizeGiteeAssetUrl(r.avatar_url) }
  }).filter((o) => o.login)
}

export async function fetchRepo(accountId: string, owner: string, repo: string, signal?: AbortSignal): Promise<Repo> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}`, signal, logAction: 'repo.get' })
  return mapRepo(data, accountId)
}

export interface RepoTreeEntry {
  path: string
  name: string
  type: 'file' | 'dir'
  sha?: string
}

/** 获取仓库递归文件树（Gitee /git/trees/{sha}?recursive=1），用于按文件名快速定位仓库内文件 */
export async function fetchRepoTree(accountId: string, owner: string, repo: string, ref: string, signal?: AbortSignal): Promise<{ items: RepoTreeEntry[]; truncated: boolean }> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/git/trees/${enc(ref)}`,
    query: { recursive: 1 },
    signal,
    timeoutMs: 30000,
    logAction: 'repo.tree',
  })
  const obj = asRecord(data)
  const rawList = Array.isArray(obj.tree) ? obj.tree : Array.isArray(data) ? data : []
  const items: RepoTreeEntry[] = []
  for (const raw of rawList) {
    const entry = asRecord(raw)
    const path = String(entry.path ?? '').replace(/^\/+/, '')
    if (!path) continue
    items.push({
      path,
      name: path.split('/').pop() || path,
      type: entry.type === 'tree' ? 'dir' : 'file',
      sha: entry.sha ? String(entry.sha) : undefined,
    })
  }
  return { items, truncated: obj.truncated === true }
}

export interface RepoUpdatePayload {
  name: string
  description?: string
  homepage?: string
  private?: boolean
  default_branch?: string
  has_issues?: boolean
  has_wiki?: boolean
  pull_requests_enabled?: boolean
  can_comment?: boolean
}

export async function updateRepo(accountId: string, owner: string, repo: string, payload: RepoUpdatePayload): Promise<Repo> {
  const data = await apiRequest<unknown>(accountId, { method: 'PATCH', path: `/repos/${enc(owner)}/${enc(repo)}`, body: payload as unknown as Record<string, unknown>, logAction: 'repo.update' })
  return mapRepo(data, accountId)
}

export async function deleteRepo(accountId: string, owner: string, repo: string): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'DELETE',
    path: `/repos/${enc(owner)}/${enc(repo)}`,
    logAction: 'repo.delete',
  })
}

export interface RepoCreatePayload {
  name: string
  path?: string
  description?: string
  homepage?: string
  private?: boolean
  autoInit?: boolean
  gitignoreTemplate?: string
  licenseTemplate?: string
  hasIssues?: boolean
  hasWiki?: boolean
  canComment?: boolean
}

export type RepoCreateTarget = { kind: 'user' } | { kind: 'org'; org: string }

export async function createRepo(accountId: string, target: RepoCreateTarget, payload: RepoCreatePayload): Promise<Repo> {
  const name = payload.name.trim()
  // Gitee 创建仓库要求同时提供 name 与 path；未填写 path 时使用用户输入的 name，而不是自动生成其他名称
  const repoPath = payload.path?.trim() || name
  const body: Record<string, unknown> = {
    name,
    path: repoPath,
    description: payload.description?.trim() || undefined,
    homepage: payload.homepage?.trim() || undefined,
    private: payload.private === true,
    auto_init: payload.autoInit === true,
    has_issues: payload.hasIssues !== false,
    has_wiki: payload.hasWiki !== false,
    can_comment: payload.canComment !== false,
  }
  if (payload.gitignoreTemplate?.trim()) body.gitignore_template = payload.gitignoreTemplate.trim()
  if (payload.licenseTemplate?.trim()) body.license_template = payload.licenseTemplate.trim()
  const path = target.kind === 'org' ? `/orgs/${enc(target.org)}/repos` : '/user/repos'
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path,
    urlencoded: body,
    logAction: 'repo.create',
  })
  const repo = mapRepo(data, accountId)
  if (!repo.owner || !repo.name || !repo.fullName.includes('/')) {
    // 极少数响应未带 full_name 时，按创建目标补全身份以便直接打开详情
    return { ...repo, owner: repo.owner || (target.kind === 'org' ? target.org : ''), name: repo.name || repoPath }
  }
  return repo
}

export async function fetchRepoLanguages(accountId: string, owner: string, repo: string): Promise<Array<{ name: string; bytes: number }>> {
  const data = await apiRequest<Record<string, number>>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/languages`, logAction: 'repo.languages' })
  return Object.entries(asRecord(data))
    .map(([name, bytes]) => ({ name, bytes: Number(bytes) || 0 }))
    .sort((a, b) => b.bytes - a.bytes)
}

export async function fetchRepoReadme(accountId: string, owner: string, repo: string, ref?: string): Promise<RepoContent | null> {
  try {
    const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/readme`, query: { ref }, logAction: 'repo.readme' })
    return mapContent(data)
  } catch (error) {
    if (error instanceof GiteeApiError && error.code === 'NOT_FOUND') return null
    throw error
  }
}

export async function fetchSubscription(accountId: string, owner: string, repo: string): Promise<boolean> {
  try {
    await apiRequest<unknown>(accountId, { path: `/user/subscriptions/${enc(owner)}/${enc(repo)}`, logAction: 'repo.subscription.get' })
    return true
  } catch (error) {
    if (error instanceof GiteeApiError && error.code === 'NOT_FOUND') return false
    throw error
  }
}

export async function subscribeRepo(accountId: string, owner: string, repo: string, watchType: 'watching' | 'ignoring' = 'watching'): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/user/subscriptions/${enc(owner)}/${enc(repo)}`,
    query: { watch_type: watchType },
    body: { watch_type: watchType },
    logAction: 'repo.subscription.put',
  })
}

export async function unsubscribeRepo(accountId: string, owner: string, repo: string): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/user/subscriptions/${enc(owner)}/${enc(repo)}`, logAction: 'repo.subscription.delete' })
}

export interface CompareResult {
  status?: string
  aheadBy: number
  behindBy: number
  totalCommits?: number
  commits: Commit[]
}

export async function compareRefs(accountId: string, owner: string, repo: string, base: string, head: string): Promise<CompareResult> {
  const data = await apiRequest<Record<string, any>>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/compare/${enc(base)}...${enc(head)}`,
    logAction: 'repo.compare',
  })
  const raw = asRecord(data)
  const commitsRaw = Array.isArray(raw.commits) ? raw.commits : []
  return {
    status: raw.status ? String(raw.status) : undefined,
    aheadBy: Number(raw.ahead_by ?? raw.aheadBy ?? commitsRaw.length) || 0,
    behindBy: Number(raw.behind_by ?? raw.behindBy ?? 0) || 0,
    totalCommits: Number(raw.total_commits ?? commitsRaw.length) || undefined,
    commits: commitsRaw.map((c: unknown) => mapCommit(c, `${owner}/${repo}`)),
  }
}

/* ============================== 分支 / 标签 ============================== */

export async function fetchBranches(
  accountId: string,
  owner: string,
  repo: string,
  params: { page?: number; perPage?: number; sort?: string; direction?: SortDirection; defaultBranch?: string; signal?: AbortSignal } = {},
): Promise<ListResult<Branch>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/branches`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 30, sort: params.sort, direction: params.direction },
    signal: params.signal,
    logAction: 'branch.list',
  })
  const list = toList(data)
  return {
    items: list.items.map((b) => mapBranch(b, params.defaultBranch ?? '', `${owner}/${repo}`)),
    total: list.total,
    hasMore: hasMoreFrom(list.items, params.perPage ?? 30, list.total),
  }
}

export async function fetchBranch(accountId: string, owner: string, repo: string, branch: string, defaultBranch = ''): Promise<Branch> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/branches/${enc(branch)}`, logAction: 'branch.get' })
  return mapBranch(data, defaultBranch, `${owner}/${repo}`)
}

export async function createBranch(accountId: string, owner: string, repo: string, params: { refs: string; branchName: string }): Promise<Branch> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/branches`,
    body: { refs: params.refs, branch_name: params.branchName },
    logAction: 'branch.create',
  })
  return mapBranch(data, '', `${owner}/${repo}`)
}

export async function setBranchProtection(accountId: string, owner: string, repo: string, branch: string): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/branches/${enc(branch)}/protection`,
    logAction: 'branch.protection.set',
  })
}

export async function removeBranchProtection(accountId: string, owner: string, repo: string, branch: string): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'DELETE',
    path: `/repos/${enc(owner)}/${enc(repo)}/branches/${enc(branch)}/protection`,
    logAction: 'branch.protection.remove',
  })
}

export interface BranchRulePayload {
  wildcard: string
  pusher: string
  merger: string
  mode: 'standard' | 'review'
  escapeList?: string[]
  newWildcard?: string
}

export async function createBranchRule(accountId: string, owner: string, repo: string, payload: BranchRulePayload): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/branches/setting/new`,
    body: {
      wildcard: payload.wildcard,
      pusher: payload.pusher,
      merger: payload.merger,
      mode: payload.mode,
      escapse_protect_branch_list: payload.escapeList ?? [],
    },
    logAction: 'branch.rule.create',
  })
}

export async function updateBranchRule(accountId: string, owner: string, repo: string, payload: BranchRulePayload): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/branches/${enc(payload.wildcard)}/setting`,
    body: {
      new_wildcard: payload.newWildcard || undefined,
      wildcard: payload.wildcard,
      pusher: payload.pusher,
      merger: payload.merger,
      mode: payload.mode,
      escapse_protect_branch_list: payload.escapeList ?? [],
    },
    logAction: 'branch.rule.update',
  })
}

export async function deleteBranchRule(accountId: string, owner: string, repo: string, wildcard: string): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'DELETE',
    path: `/repos/${enc(owner)}/${enc(repo)}/branches/${enc(wildcard)}/setting`,
    logAction: 'branch.rule.delete',
  })
}

export async function fetchTags(
  accountId: string,
  owner: string,
  repo: string,
  params: { page?: number; perPage?: number; sort?: string; direction?: SortDirection; signal?: AbortSignal } = {},
): Promise<ListResult<Tag>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/tags`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 30, sort: params.sort, direction: params.direction },
    signal: params.signal,
    logAction: 'tag.list',
  })
  const list = toList(data)
  return { items: list.items.map((t) => mapTag(t, `${owner}/${repo}`)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 30, list.total) }
}

export async function createTag(accountId: string, owner: string, repo: string, params: { refs: string; tagName: string; message?: string }): Promise<Tag> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/tags`,
    body: { refs: params.refs, tag_name: params.tagName, tag_message: params.message || undefined },
    logAction: 'tag.create',
  })
  return mapTag(data, `${owner}/${repo}`)
}

/* ============================== 提交 ============================== */

export async function fetchCommits(
  accountId: string,
  owner: string,
  repo: string,
  query: IssueListQuery & { sha?: string; path?: string; author?: string; since?: string; until?: string; page?: number; perPage?: number } = {},
  signal?: AbortSignal,
): Promise<ListResult<Commit>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/commits`,
    query: {
      sha: query.sha,
      path: query.path,
      author: query.author,
      since: query.since,
      until: query.until,
      page: query.page ?? 1,
      per_page: query.perPage ?? 20,
    },
    signal,
    logAction: 'commit.list',
  })
  const list = toList(data)
  return { items: list.items.map((c) => mapCommit(c, `${owner}/${repo}`)), total: list.total, hasMore: hasMoreFrom(list.items, query.perPage ?? 20, list.total) }
}

export async function fetchCommit(accountId: string, owner: string, repo: string, sha: string, signal?: AbortSignal): Promise<Commit> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/commits/${enc(sha)}`, signal, logAction: 'commit.get' })
  return mapCommit(data, `${owner}/${repo}`)
}

/* ============================== 文件 ============================== */

export async function fetchContents(accountId: string, owner: string, repo: string, path = '', ref?: string, signal?: AbortSignal): Promise<RepoContent[]> {
  const suffix = path ? `/${encodePath(path)}` : ''
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/contents${suffix}`,
    query: { ref },
    signal,
    logAction: 'file.list',
  })
  if (Array.isArray(data)) return data.map(mapContent)
  const obj = asRecord(data)
  // 某些目录响应会包一层
  if (Array.isArray(obj.list)) return obj.list.map(mapContent)
  if (Array.isArray(obj.items)) return obj.items.map(mapContent)
  return [mapContent(data)]
}

export async function fetchFileRaw(accountId: string, owner: string, repo: string, path: string, ref?: string, signal?: AbortSignal): Promise<string> {
  return apiRequest<string>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/raw/${encodePath(path)}`,
    query: { ref },
    responseType: 'text',
    accept: '*/*',
    signal,
    timeoutMs: 30000,
    logAction: 'file.raw',
  })
}

/** 获取二进制内容（图片等），返回 Blob；同时可用于带鉴权的文件下载 */
export async function fetchFileBlob(accountId: string, owner: string, repo: string, path: string, ref?: string, signal?: AbortSignal): Promise<Blob> {
  const response = await apiRequest<Response>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/raw/${encodePath(path)}`,
    query: { ref },
    responseType: 'response',
    accept: '*/*',
    signal,
    timeoutMs: 120000,
    logAction: 'file.blob',
  })
  return response.blob()
}

export interface FileCommitPayload {
  content: string
  message: string
  branch?: string
  sha?: string
  author?: { name: string; email: string }
  committer?: { name: string; email: string }
}

function buildFileBody(payload: FileCommitPayload, includeContent: boolean) {
  const body: Record<string, unknown> = {
    message: payload.message,
    branch: payload.branch || undefined,
    author: payload.author,
    committer: payload.committer,
  }
  if (includeContent) body.content = encodeBase64Utf8(payload.content)
  if (payload.sha) body.sha = payload.sha
  return body
}

export async function createFile(accountId: string, owner: string, repo: string, path: string, payload: FileCommitPayload): Promise<unknown> {
  return apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/contents/${encodePath(path)}`,
    body: buildFileBody(payload, true),
    logAction: 'file.create',
  })
}

export async function updateFile(accountId: string, owner: string, repo: string, path: string, payload: FileCommitPayload): Promise<unknown> {
  if (!payload.sha) throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '更新文件必须提供最新 sha' })
  return apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/contents/${encodePath(path)}`,
    body: buildFileBody(payload, true),
    logAction: 'file.update',
  })
}

export async function deleteFile(accountId: string, owner: string, repo: string, path: string, payload: FileCommitPayload): Promise<unknown> {
  if (!payload.sha) throw new GiteeApiError({ code: 'VALIDATION_ERROR', message: '删除文件必须提供最新 sha' })
  return apiRequest<unknown>(accountId, {
    method: 'DELETE',
    path: `/repos/${enc(owner)}/${enc(repo)}/contents/${encodePath(path)}`,
    body: buildFileBody(payload, false),
    logAction: 'file.delete',
  })
}

/* ============================== Issue ============================== */

export interface IssueQueryParams {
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

export async function fetchIssues(accountId: string, owner: string, repo: string, params: IssueQueryParams = {}, signal?: AbortSignal): Promise<ListResult<Issue>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/issues`,
    query: {
      state: params.state,
      labels: params.labels,
      assignee: params.assignee,
      creator: params.creator,
      milestone: params.milestone,
      since: params.since,
      q: params.q,
      sort: params.sort,
      direction: params.direction,
      page: params.page ?? 1,
      per_page: params.perPage ?? 20,
    },
    signal,
    logAction: 'issue.list',
  })
  const list = toList(data)
  return { items: list.items.map((i) => mapIssue(i, `${owner}/${repo}`)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

export async function fetchIssue(accountId: string, owner: string, repo: string, number: string | number, signal?: AbortSignal): Promise<Issue> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/issues/${enc(number)}`, signal, logAction: 'issue.get' })
  return mapIssue(data, `${owner}/${repo}`)
}

export interface IssuePayload {
  title?: string
  body?: string
  state?: string
  assignee?: string
  collaborators?: string
  milestone?: number | string
  labels?: string[]
  issueType?: string
}

function buildIssueBody(repo: string, payload: IssuePayload, includeRepo: boolean) {
  const body: Record<string, unknown> = {}
  if (includeRepo) body.repo = repo
  if (payload.title !== undefined) body.title = payload.title
  if (payload.body !== undefined) body.body = payload.body
  if (payload.state !== undefined) body.state = payload.state
  if (payload.assignee !== undefined) body.assignee = payload.assignee
  if (payload.collaborators !== undefined) body.collaborators = payload.collaborators
  if (payload.milestone !== undefined) body.milestone = Number(payload.milestone)
  if (payload.labels !== undefined) body.labels = payload.labels.join(',')
  if (payload.issueType !== undefined) body.issue_type = payload.issueType
  return body
}

export async function createIssue(accountId: string, owner: string, repo: string, payload: IssuePayload): Promise<Issue> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/issues`,
    body: buildIssueBody(repo, payload, true),
    logAction: 'issue.create',
  })
  return mapIssue(data, `${owner}/${repo}`)
}

export async function updateIssue(accountId: string, owner: string, repo: string, number: string | number, payload: IssuePayload): Promise<Issue> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/issues/${enc(number)}`,
    body: buildIssueBody(repo, payload, true),
    logAction: 'issue.update',
  })
  return mapIssue(data, `${owner}/${repo}`)
}

export async function fetchIssueComments(
  accountId: string,
  owner: string,
  repo: string,
  number: string | number,
  params: { page?: number; perPage?: number; order?: string; since?: string; signal?: AbortSignal } = {},
): Promise<ListResult<IssueComment>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/issues/${enc(number)}/comments`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 30, order: params.order, since: params.since },
    signal: params.signal,
    logAction: 'issue.comment.list',
  })
  const list = toList(data)
  return { items: list.items.map(mapIssueComment), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 30, list.total) }
}

export async function createIssueComment(accountId: string, owner: string, repo: string, number: string | number, body: string): Promise<IssueComment> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/issues/${enc(number)}/comments`,
    body: { body },
    logAction: 'issue.comment.create',
  })
  return mapIssueComment(data)
}

export async function updateIssueComment(accountId: string, owner: string, repo: string, commentId: number, body: string): Promise<IssueComment> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/${enc(repo)}/issues/comments/${enc(commentId)}`,
    body: { body },
    logAction: 'issue.comment.update',
  })
  return mapIssueComment(data)
}

export async function deleteIssueComment(accountId: string, owner: string, repo: string, commentId: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/issues/comments/${enc(commentId)}`, logAction: 'issue.comment.delete' })
}

export async function fetchLabels(accountId: string, owner: string, repo: string): Promise<Label[]> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/labels`, logAction: 'label.list' })
  return toList(data).items.map(mapLabel)
}

export async function createLabel(accountId: string, owner: string, repo: string, payload: { name: string; color: string; description?: string }): Promise<Label> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/labels`,
    body: { name: payload.name, color: payload.color, description: payload.description },
    logAction: 'label.create',
  })
  return mapLabel(data)
}

export async function updateLabel(accountId: string, owner: string, repo: string, originalName: string, payload: { name: string; color: string; description?: string }): Promise<Label> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/${enc(repo)}/labels/${enc(originalName)}`,
    body: { name: payload.name, color: payload.color, description: payload.description },
    logAction: 'label.update',
  })
  return mapLabel(data)
}

export async function deleteLabel(accountId: string, owner: string, repo: string, name: string): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/labels/${enc(name)}`, logAction: 'label.delete' })
}

export async function replaceIssueLabels(accountId: string, owner: string, repo: string, number: string | number, labels: string[]): Promise<Label[]> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/issues/${enc(number)}/labels`,
    body: labels,
    logAction: 'issue.labels.replace',
  })
  return toList(data).items.map(mapLabel)
}

export async function fetchMilestones(accountId: string, owner: string, repo: string, params: { state?: string; page?: number; perPage?: number } = {}): Promise<ListResult<Milestone>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/milestones`,
    query: { state: params.state, page: params.page ?? 1, per_page: params.perPage ?? 50 },
    logAction: 'milestone.list',
  })
  const list = toList(data)
  const items = list.items.map(mapMilestone).filter((m): m is Milestone => !!m)
  return { items, total: list.total, hasMore: items.length >= (params.perPage ?? 50) }
}

export async function createMilestone(accountId: string, owner: string, repo: string, payload: { title: string; dueOn: string; state?: string; description?: string }): Promise<Milestone> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/milestones`,
    body: { title: payload.title, due_on: payload.dueOn, state: payload.state, description: payload.description },
    logAction: 'milestone.create',
  })
  return mapMilestone(data) ?? { number: 0, title: payload.title }
}

export async function updateMilestone(accountId: string, owner: string, repo: string, number: number, payload: { title: string; dueOn: string; state?: string; description?: string }): Promise<Milestone> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/${enc(repo)}/milestones/${enc(number)}`,
    body: { title: payload.title, due_on: payload.dueOn, state: payload.state, description: payload.description },
    logAction: 'milestone.update',
  })
  return mapMilestone(data) ?? { number, title: payload.title }
}

export async function deleteMilestone(accountId: string, owner: string, repo: string, number: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/milestones/${enc(number)}`, logAction: 'milestone.delete' })
}

export async function fetchUserIssues(
  accountId: string,
  params: { filter?: string; state?: string; page?: number; perPage?: number } = {},
  signal?: AbortSignal,
): Promise<ListResult<Issue>> {
  const data = await apiRequest<unknown>(accountId, {
    path: '/user/issues',
    query: { filter: params.filter ?? 'assigned', state: params.state ?? 'open', page: params.page ?? 1, per_page: params.perPage ?? 10 },
    signal,
    logAction: 'issue.user',
  })
  const list = toList(data)
  return { items: list.items.map((i) => mapIssue(i)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 10, list.total) }
}

/* ============================== Pull Request ============================== */

export interface PullQueryParams {
  state?: string
  head?: string
  base?: string
  author?: string
  assignee?: string
  tester?: string
  labels?: string
  since?: string
  sort?: string
  direction?: SortDirection
  page?: number
  perPage?: number
}

export async function fetchPulls(accountId: string, owner: string, repo: string, params: PullQueryParams = {}, signal?: AbortSignal): Promise<ListResult<PullRequest>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls`,
    query: {
      state: params.state,
      head: params.head,
      base: params.base,
      author: params.author,
      assignee: params.assignee,
      tester: params.tester,
      labels: params.labels,
      since: params.since,
      sort: params.sort,
      direction: params.direction,
      page: params.page ?? 1,
      per_page: params.perPage ?? 20,
    },
    signal,
    logAction: 'pull.list',
  })
  const list = toList(data)
  return { items: list.items.map((p) => mapPull(p, `${owner}/${repo}`)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

export async function fetchPull(accountId: string, owner: string, repo: string, number: number, signal?: AbortSignal): Promise<PullRequest> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}`, signal, logAction: 'pull.get' })
  return mapPull(data, `${owner}/${repo}`)
}

export interface CreatePullPayload {
  title: string
  head: string
  base: string
  body?: string
  draft?: boolean
  labels?: string
  assignees?: string
  testers?: string
  milestoneNumber?: number
  issue?: string
  pruneSourceBranch?: boolean
  closeRelatedIssue?: boolean
}

export async function createPull(accountId: string, owner: string, repo: string, payload: CreatePullPayload): Promise<PullRequest> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls`,
    body: {
      title: payload.title,
      head: payload.head,
      base: payload.base,
      body: payload.body,
      draft: payload.draft,
      labels: payload.labels || undefined,
      assignees: payload.assignees || undefined,
      testers: payload.testers || undefined,
      milestone_number: payload.milestoneNumber,
      issue: payload.issue || undefined,
      prune_source_branch: payload.pruneSourceBranch,
      close_related_issue: payload.closeRelatedIssue,
    },
    logAction: 'pull.create',
  })
  return mapPull(data, `${owner}/${repo}`)
}

export async function updatePull(
  accountId: string,
  owner: string,
  repo: string,
  number: number,
  payload: { title?: string; body?: string; state?: 'open' | 'closed'; draft?: boolean },
): Promise<PullRequest> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}`,
    body: payload,
    logAction: 'pull.update',
  })
  return mapPull(data, `${owner}/${repo}`)
}

export async function mergePull(
  accountId: string,
  owner: string,
  repo: string,
  number: number,
  payload: { mergeMethod?: 'merge' | 'squash' | 'rebase'; pruneSourceBranch?: boolean; closeRelatedIssue?: boolean; title?: string; description?: string },
): Promise<unknown> {
  return apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/merge`,
    body: {
      merge_method: payload.mergeMethod ?? 'merge',
      prune_source_branch: payload.pruneSourceBranch,
      close_related_issue: payload.closeRelatedIssue,
      title: payload.title || undefined,
      description: payload.description || undefined,
    },
    logAction: 'pull.merge',
  })
}

export async function isPullMerged(accountId: string, owner: string, repo: string, number: number): Promise<boolean> {
  try {
    const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/merge`, logAction: 'pull.isMerged' })
    return !!data
  } catch {
    return false
  }
}

export async function fetchPullCommits(accountId: string, owner: string, repo: string, number: number): Promise<Commit[]> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/commits`, logAction: 'pull.commits' })
  return toList(data).items.map((c) => mapCommit(c, `${owner}/${repo}`))
}

export async function fetchPullFiles(accountId: string, owner: string, repo: string, number: number): Promise<PrFile[]> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/files`, logAction: 'pull.files' })
  return toList(data).items.map(mapPrFile)
}

export interface PullCommentPayload {
  body: string
  commitId?: string
  path?: string
  position?: number
}

export async function fetchPullComments(accountId: string, owner: string, repo: string, number: number, params: { page?: number; perPage?: number } = {}): Promise<ListResult<PrComment>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/comments`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 50 },
    logAction: 'pull.comment.list',
  })
  const list = toList(data)
  return { items: list.items.map(mapPrComment), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 50, list.total) }
}

export async function createPullComment(accountId: string, owner: string, repo: string, number: number, payload: PullCommentPayload): Promise<PrComment> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/comments`,
    body: {
      body: payload.body,
      commit_id: payload.commitId || undefined,
      path: payload.path || undefined,
      position: payload.position,
    },
    logAction: 'pull.comment.create',
  })
  return mapPrComment(data)
}

export async function updatePullComment(accountId: string, owner: string, repo: string, commentId: number, body: string): Promise<PrComment> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/comments/${enc(commentId)}`,
    body: { body },
    logAction: 'pull.comment.update',
  })
  return mapPrComment(data)
}

export async function deletePullComment(accountId: string, owner: string, repo: string, commentId: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/pulls/comments/${enc(commentId)}`, logAction: 'pull.comment.delete' })
}

export async function resolvePullComment(accountId: string, owner: string, repo: string, commentId: number, resolved: boolean): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/comments/${enc(commentId)}/${resolved ? 'resolve' : 'unresolve'}`,
    logAction: 'pull.comment.resolve',
  })
}

export async function fetchPullIssues(accountId: string, owner: string, repo: string, number: number): Promise<Issue[]> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/issues`,
    query: { page: 1, per_page: 50 },
    logAction: 'pull.issues',
  })
  return toList(data).items.map((i) => mapIssue(i, `${owner}/${repo}`))
}

export async function fetchPullOperateLogs(accountId: string, owner: string, repo: string, number: number): Promise<PrOperateLog[]> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/operate_logs`, logAction: 'pull.logs' })
  return toList(data).items.map((item) => {
    const r = asRecord(item)
    return {
      id: typeof r.id === 'number' ? r.id : undefined,
      action: r.action ? String(r.action) : undefined,
      content: r.content ? String(r.content) : undefined,
      user: r.user ? mapUser(r.user) : undefined,
      createdAt: r.created_at ? String(r.created_at) : r.createdAt ? String(r.createdAt) : undefined,
      raw: r,
    }
  })
}

export async function reviewPull(accountId: string, owner: string, repo: string, number: number, force = false): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/review`,
    query: { force },
    body: { force },
    logAction: 'pull.review',
  })
}

export async function testPull(accountId: string, owner: string, repo: string, number: number, force = false): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/test`,
    query: { force },
    body: { force },
    logAction: 'pull.test',
  })
}

export async function assignPullAssignees(accountId: string, owner: string, repo: string, number: number, assignees: string): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'POST', path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/assignees`, body: { assignees }, logAction: 'pull.assignees.add' })
}

export async function removePullAssignees(accountId: string, owner: string, repo: string, number: number, assignees: string): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/pulls/${enc(number)}/assignees`, query: { assignees }, body: { assignees }, logAction: 'pull.assignees.remove' })
}

export async function fetchCheckRuns(accountId: string, owner: string, repo: string, ref: string): Promise<CheckRun[]> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/commits/${enc(ref)}/check-runs`,
    query: { page: 1, per_page: 50 },
    logAction: 'check.list',
  })
  return toList(data).items.map(mapCheckRun)
}

/* ============================== Release ============================== */

export async function fetchReleases(accountId: string, owner: string, repo: string, params: { page?: number; perPage?: number; direction?: SortDirection; signal?: AbortSignal } = {}): Promise<ListResult<Release>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/releases`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 20, direction: params.direction },
    signal: params.signal,
    logAction: 'release.list',
  })
  const list = toList(data)
  return { items: list.items.map((r) => mapRelease(r, `${owner}/${repo}`)), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

export async function fetchRelease(accountId: string, owner: string, repo: string, id: number): Promise<Release> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/releases/${enc(id)}`, logAction: 'release.get' })
  return mapRelease(data, `${owner}/${repo}`)
}

export async function fetchReleaseByTag(accountId: string, owner: string, repo: string, tag: string): Promise<Release> {
  const data = await apiRequest<unknown>(accountId, { path: `/repos/${enc(owner)}/${enc(repo)}/releases/tags/${enc(tag)}`, logAction: 'release.getByTag' })
  return mapRelease(data, `${owner}/${repo}`)
}

export interface ReleasePayload {
  tagName: string
  name: string
  body: string
  prerelease?: boolean
  targetCommitish?: string
}

export async function createRelease(accountId: string, owner: string, repo: string, payload: ReleasePayload): Promise<Release> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/releases`,
    body: {
      tag_name: payload.tagName,
      name: payload.name,
      body: payload.body,
      prerelease: payload.prerelease ?? false,
      target_commitish: payload.targetCommitish || 'master',
    },
    logAction: 'release.create',
  })
  return mapRelease(data, `${owner}/${repo}`)
}

export async function updateRelease(accountId: string, owner: string, repo: string, id: number, payload: ReleasePayload): Promise<Release> {
  const data = await apiRequest<unknown>(accountId, {
    method: 'PATCH',
    path: `/repos/${enc(owner)}/${enc(repo)}/releases/${enc(id)}`,
    body: { tag_name: payload.tagName, name: payload.name, body: payload.body, prerelease: payload.prerelease ?? false },
    logAction: 'release.update',
  })
  return mapRelease(data, `${owner}/${repo}`)
}

export async function deleteRelease(accountId: string, owner: string, repo: string, id: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/releases/${enc(id)}`, logAction: 'release.delete' })
}

export async function fetchReleaseAssets(accountId: string, owner: string, repo: string, releaseId: number): Promise<ReleaseAsset[]> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/releases/${enc(releaseId)}/attach_files`,
    query: { page: 1, per_page: 100 },
    logAction: 'release.assets.list',
  })
  return toList(data).items.map(mapReleaseAsset)
}

export async function uploadReleaseAsset(accountId: string, owner: string, repo: string, releaseId: number, file: File): Promise<ReleaseAsset> {
  const fd = new FormData()
  fd.append('file', file, file.name)
  const data = await apiRequest<unknown>(accountId, {
    method: 'POST',
    path: `/repos/${enc(owner)}/${enc(repo)}/releases/${enc(releaseId)}/attach_files`,
    formData: fd,
    timeoutMs: 10 * 60 * 1000,
    retries: 0,
    logAction: 'release.assets.upload',
  })
  return mapReleaseAsset(data)
}

export async function deleteReleaseAsset(accountId: string, owner: string, repo: string, releaseId: number, attachFileId: number): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'DELETE',
    path: `/repos/${enc(owner)}/${enc(repo)}/releases/${enc(releaseId)}/attach_files/${enc(attachFileId)}`,
    logAction: 'release.assets.delete',
  })
}

/* ============================== SSH Key ============================== */

export async function fetchSshKeys(accountId: string, params: { page?: number; perPage?: number } = {}): Promise<ListResult<SshKey>> {
  const data = await apiRequest<unknown>(accountId, { path: '/user/keys', query: { page: params.page ?? 1, per_page: params.perPage ?? 50 }, logAction: 'sshkey.list' })
  const list = toList(data)
  return { items: list.items.map(mapSshKey), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 50, list.total) }
}

export async function createSshKey(accountId: string, payload: { title: string; key: string }): Promise<SshKey> {
  const data = await apiRequest<unknown>(accountId, { method: 'POST', path: '/user/keys', body: payload, logAction: 'sshkey.create' })
  return mapSshKey(data)
}

export async function deleteSshKey(accountId: string, id: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/user/keys/${enc(id)}`, logAction: 'sshkey.delete' })
}

/* ============================== 协作者 ============================== */

export async function fetchCollaborators(accountId: string, owner: string, repo: string, params: { page?: number; perPage?: number } = {}): Promise<ListResult<Collaborator>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/collaborators`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 50 },
    logAction: 'collaborator.list',
  })
  const list = toList(data)
  return { items: list.items.map(mapCollaborator), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 50, list.total) }
}

export async function addOrUpdateCollaborator(accountId: string, owner: string, repo: string, username: string, permission: 'pull' | 'push' | 'admin'): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: `/repos/${enc(owner)}/${enc(repo)}/collaborators/${enc(username)}`,
    query: { permission },
    body: { permission },
    logAction: 'collaborator.put',
  })
}

export async function removeCollaborator(accountId: string, owner: string, repo: string, username: string): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/collaborators/${enc(username)}`, logAction: 'collaborator.remove' })
}

/* ============================== Webhook ============================== */

export async function fetchHooks(accountId: string, owner: string, repo: string, params: { page?: number; perPage?: number } = {}): Promise<ListResult<Webhook>> {
  const data = await apiRequest<unknown>(accountId, {
    path: `/repos/${enc(owner)}/${enc(repo)}/hooks`,
    query: { page: params.page ?? 1, per_page: params.perPage ?? 50 },
    logAction: 'hook.list',
  })
  const list = toList(data)
  return { items: list.items.map(mapWebhook), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 50, list.total) }
}

export interface WebhookPayload {
  url: string
  title?: string
  encryptionType?: number
  password?: string
  pushEvents?: boolean
  tagPushEvents?: boolean
  issuesEvents?: boolean
  noteEvents?: boolean
  mergeRequestsEvents?: boolean
}

function hookBody(payload: WebhookPayload) {
  return {
    url: payload.url,
    title: payload.title,
    encryption_type: payload.encryptionType,
    password: payload.password,
    push_events: payload.pushEvents ?? false,
    tag_push_events: payload.tagPushEvents ?? false,
    issues_events: payload.issuesEvents ?? false,
    note_events: payload.noteEvents ?? false,
    merge_requests_events: payload.mergeRequestsEvents ?? false,
  }
}

export async function createHook(accountId: string, owner: string, repo: string, payload: WebhookPayload): Promise<Webhook> {
  const data = await apiRequest<unknown>(accountId, { method: 'POST', path: `/repos/${enc(owner)}/${enc(repo)}/hooks`, body: hookBody(payload), logAction: 'hook.create' })
  return mapWebhook(data)
}

export async function updateHook(accountId: string, owner: string, repo: string, id: number, payload: WebhookPayload): Promise<Webhook> {
  const data = await apiRequest<unknown>(accountId, { method: 'PATCH', path: `/repos/${enc(owner)}/${enc(repo)}/hooks/${enc(id)}`, body: hookBody(payload), logAction: 'hook.update' })
  return mapWebhook(data)
}

export async function deleteHook(accountId: string, owner: string, repo: string, id: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'DELETE', path: `/repos/${enc(owner)}/${enc(repo)}/hooks/${enc(id)}`, logAction: 'hook.delete' })
}

export async function testHook(accountId: string, owner: string, repo: string, id: number): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'POST', path: `/repos/${enc(owner)}/${enc(repo)}/hooks/${enc(id)}/tests`, logAction: 'hook.test' })
}

/* ============================== 通知 ============================== */

export async function fetchNotificationCount(accountId: string, unread = true): Promise<number> {
  const data = await apiRequest<Record<string, any>>(accountId, { path: '/notifications/count', query: { unread }, logAction: 'notification.count' })
  const raw = asRecord(data)
  return Number(raw.notification_count ?? raw.total_count ?? raw.unread_count ?? 0) || 0
}

export async function fetchNotifications(
  accountId: string,
  params: { unread?: boolean; type?: string; page?: number; perPage?: number; since?: string; signal?: AbortSignal } = {},
): Promise<ListResult<NotificationItem>> {
  const result = await apiRequestWithMeta<unknown>(accountId, {
    path: '/notifications/threads',
    query: {
      unread: params.unread === undefined ? undefined : params.unread,
      type: params.type,
      page: params.page ?? 1,
      per_page: params.perPage ?? 20,
      since: params.since,
    },
    signal: params.signal,
    logAction: 'notification.list',
  })
  const list = toList<Record<string, any>>(result.data)
  let total = list.total
  if (total === undefined) {
    const headerTotal = Number(result.meta.headers.get('total_count') ?? '')
    if (Number.isFinite(headerTotal) && result.meta.headers.get('total_count') !== null) total = headerTotal
  }
  const items = list.items.map((n) => mapNotification(n, accountId))
  return { items, total, hasMore: total !== undefined ? items.length < total && items.length >= (params.perPage ?? 20) : items.length >= (params.perPage ?? 20) }
}

export async function markNotificationRead(accountId: string, id: string): Promise<void> {
  await apiRequest<unknown>(accountId, { method: 'PATCH', path: `/notifications/threads/${enc(id)}`, logAction: 'notification.read' })
}

export async function markAllNotificationsRead(accountId: string, ids?: string[]): Promise<void> {
  await apiRequest<unknown>(accountId, {
    method: 'PUT',
    path: '/notifications/threads',
    query: ids && ids.length ? { ids: ids.join(',') } : undefined,
    body: ids && ids.length ? { ids: ids.join(',') } : { ids: '' },
    logAction: 'notification.readAll',
  })
}

/* ============================== 搜索 ============================== */

export interface SearchRepoParams {
  q: string
  page?: number
  perPage?: number
  owner?: string
  fork?: boolean
  language?: string
  sort?: string
  order?: string
  signal?: AbortSignal
}

export async function searchRepos(accountId: string | null, params: SearchRepoParams): Promise<ListResult<SearchRepoResult>> {
  const query: Record<string, unknown> = {
    q: params.q,
    page: params.page ?? 1,
    per_page: params.perPage ?? 20,
    owner: params.owner,
    fork: params.fork,
    language: params.language,
    sort: params.sort,
    order: params.order,
  }
  if (accountId) {
    const result = await apiRequestWithMeta<unknown>(accountId, { path: '/search/repositories', query, signal: params.signal, logAction: 'search.repos' })
    const list = toList<Record<string, any>>(result.data)
    return { items: list.items.map(mapSearchRepo), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
  }
  const result = await apiRequestWithMeta<unknown>('', { path: '/search/repositories', query, public: true, signal: params.signal, logAction: 'search.repos.public' })
  const list = toList<Record<string, any>>(result.data)
  return { items: list.items.map(mapSearchRepo), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

export interface SearchIssueParams {
  q: string
  page?: number
  perPage?: number
  repo?: string
  language?: string
  label?: string
  state?: string
  author?: string
  assignee?: string
  sort?: string
  order?: string
  signal?: AbortSignal
}

export async function searchIssues(accountId: string | null, params: SearchIssueParams): Promise<ListResult<SearchIssueResult>> {
  const query: Record<string, unknown> = {
    q: params.q,
    page: params.page ?? 1,
    per_page: params.perPage ?? 20,
    repo: params.repo,
    language: params.language,
    label: params.label,
    state: params.state,
    author: params.author,
    assignee: params.assignee,
    sort: params.sort,
    order: params.order,
  }
  const result = accountId
    ? await apiRequestWithMeta<unknown>(accountId, { path: '/search/issues', query, signal: params.signal, logAction: 'search.issues' })
    : await apiRequestWithMeta<unknown>('', { path: '/search/issues', query, public: true, signal: params.signal, logAction: 'search.issues.public' })
  const list = toList<Record<string, any>>(result.data)
  return { items: list.items.map(mapSearchIssue), total: list.total, hasMore: hasMoreFrom(list.items, params.perPage ?? 20, list.total) }
}

export async function searchUsers(accountId: string | null, q: string, page = 1, perPage = 10): Promise<GiteeUserBasic[]> {
  const query = { q, page, per_page: perPage }
  const result = accountId
    ? await apiRequestWithMeta<unknown>(accountId, { path: '/search/users', query, logAction: 'search.users' })
    : await apiRequestWithMeta<unknown>('', { path: '/search/users', query, public: true, logAction: 'search.users.public' })
  const list = toList(result.data)
  return list.items.map((u) => mapUser(u))
}

/** 归档（zipball）下载地址与请求头（文件名由下载器按 Content-Disposition 推断） */
export function buildArchiveRequest(
  accountId: string,
  owner: string,
  repo: string,
  ref: string,
  expectedPath?: string,
): { path: string; query: Record<string, unknown>; url: string } {
  const query: Record<string, unknown> = { ref, expected_path: expectedPath || undefined }
  // url 仅作展示/直链下载；鉴权头由调用方根据账号令牌模式补充
  const url = `https://gitee.com/api/v5/repos/${enc(owner)}/${enc(repo)}/zipball${expectedPath || ref ? `?${new URLSearchParams(Object.entries({ ref: ref || '', expected_path: expectedPath || '' }).filter(([, v]) => v) as [string, string][]).toString()}` : ''}`
  return { path: `/repos/${enc(owner)}/${enc(repo)}/zipball`, query, url: url.replace(/\?$/, '') }
}

export { webRepoUrl }
