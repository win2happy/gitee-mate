import {
  normalizeHexColor,
  parseDate,
} from '@/shared/format'
import { normalizeGiteeAssetUrl } from '@/shared/url'
import type {
  Branch,
  CheckRun,
  Collaborator,
  Commit,
  CommitFile,
  GiteeUserBasic,
  Issue,
  IssueComment,
  Label,
  Milestone,
  NotificationItem,
  PrComment,
  PrFile,
  PullRequest,
  Release,
  ReleaseAsset,
  Repo,
  RepoContent,
  RepoPermission,
  SearchIssueResult,
  SearchRepoResult,
  SshKey,
  Tag,
  Webhook,
} from '@/shared/types'

type Raw = Record<string, any>

export function asRecord(value: unknown): Raw {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {}
}

export function asArray<T = Raw>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

function str(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return fallback
  return String(value)
}

function num(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

function bool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  return undefined
}

export function webRepoUrl(fullName: string, suffix = ''): string {
  const clean = (fullName || '').replace(/^\/+/, '')
  return `https://gitee.com/${clean}${suffix}`
}

export function mapUser(raw: unknown): GiteeUserBasic {
  const r = asRecord(raw)
  return {
    id: num(r.id),
    login: str(r.login ?? r.username ?? r.name),
    name: str(r.name) || undefined,
    avatarUrl: normalizeGiteeAssetUrl(r.avatar_url),
    htmlUrl: str(r.html_url) || undefined,
  }
}

function mapAssignee(raw: unknown): GiteeUserBasic & { accepted?: boolean } {
  const r = asRecord(raw)
  const accepted = bool(r.accept) ?? bool(r.accepted) ?? bool(r.assignee)
  return { ...mapUser(raw), accepted }
}

function mapPermission(raw: unknown): RepoPermission | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = asRecord(raw)
  if (r.admin === undefined && r.push === undefined && r.pull === undefined) return undefined
  return {
    admin: r.admin === true,
    push: r.push === true || r.admin === true,
    pull: r.pull === true || r.push === true || r.admin === true,
  }
}

export function mapRepo(raw: unknown, accountId?: string): Repo {
  const r = asRecord(raw)
  const namespacePath = str(r.namespace?.path)
  const repoPath = str(r.path)
  const fullNameRaw = str(r.full_name)
  const [fullOwner = '', fullRepo = ''] = fullNameRaw.split('/')
  // owner/name 用于拼接 /repos/{owner}/{repo} 请求，必须是「空间地址 path / 仓库 path」。
  // 不能用 owner.login 或显示名 name：企业仓库下它们可能与路径不同（例：login=shunjl，实际路径=gzaoxun）。
  const owner = namespacePath || fullOwner || str(r.owner?.login) || ''
  const name = repoPath || fullRepo || str(r.name) || ''
  const fullName = fullNameRaw || `${owner}/${name}`
  const nsType = str(r.namespace?.type)
  const isOrg = /org|enterprise|group/i.test(nsType) || str(r.owner?.type).toLowerCase() === 'organization'
  const parentRaw = asRecord(r.parent)
  return {
    id: num(r.id) ?? 0,
    accountId,
    owner,
    name,
    fullName,
    humanName: str(r.human_name) || undefined,
    description: str(r.description) || undefined,
    htmlUrl: str(r.html_url) || webRepoUrl(fullName),
    sshUrl: str(r.ssh_url) || `git@gitee.com:${fullName}.git`,
    cloneUrl: str(r.clone_url) || `${webRepoUrl(fullName)}.git`,
    defaultBranch: str(r.default_branch) || 'master',
    language: str(r.language) || undefined,
    license: typeof r.license === 'string' ? r.license : str(r.license?.name) || undefined,
    private: r.private === true,
    fork: r.fork === true,
    archived: r.archived === true,
    organization: isOrg ? str(r.namespace?.path ?? r.owner?.login) || undefined : undefined,
    namespaceType: nsType || undefined,
    starCount: num(r.stargazers_count ?? r.star_count ?? r.stars_count),
    forkCount: num(r.forks_count ?? r.fork_count),
    openIssuesCount: num(r.open_issues_count),
    watcherCount: num(r.watchers_count),
    pushedAt: str(r.pushed_at) || undefined,
    updatedAt: str(r.updated_at) || undefined,
    createdAt: str(r.created_at) || undefined,
    permission: mapPermission(r.permission),
    parent: parentRaw.full_name
      ? {
          fullName: str(parentRaw.full_name),
          htmlUrl: str(parentRaw.html_url) || webRepoUrl(str(parentRaw.full_name)),
          defaultBranch: str(parentRaw.default_branch) || undefined,
        }
      : undefined,
    homepage: str(r.homepage) || undefined,
    watched: bool(r.watched),
    stared: bool(r.stared),
    relation: str(r.relation) || undefined,
    hasIssues: bool(r.has_issues),
    pullRequestsEnabled: bool(r.pull_requests_enabled),
    rawKeys: Object.keys(r),
  }
}

export function mapBranch(raw: unknown, defaultBranch = '', repoFullName = ''): Branch {
  const r = asRecord(raw)
  const name = str(r.name)
  let commitSha = ''
  let commitMessage: string | undefined
  let commitDate: string | undefined
  let authorName: string | undefined
  if (typeof r.commit === 'string') {
    commitSha = r.commit
  } else {
    const c = asRecord(r.commit)
    commitSha = str(c.sha ?? c.id)
    const nested = asRecord(c.commit)
    commitMessage = str(nested.message ?? c.message) || undefined
    const author = asRecord(nested.author ?? c.author)
    commitDate = str(author.date ?? c.created_at) || undefined
    authorName = str(author.name ?? c.author?.login) || undefined
  }
  return {
    name,
    commitSha,
    commitMessage,
    commitDate,
    authorName,
    protected: r.protected === true,
    default: !!name && name === defaultBranch,
    htmlUrl: repoFullName ? webRepoUrl(repoFullName, `/tree/${encodeURIComponent(name).replace(/%2F/g, '/')}`) : undefined,
  }
}

export function mapTag(raw: unknown, repoFullName = ''): Tag {
  const r = asRecord(raw)
  const name = str(r.name)
  let commitSha = ''
  let message = str(r.message) || undefined
  let createdAt: string | undefined
  let taggerName: string | undefined
  if (typeof r.commit === 'string') {
    commitSha = r.commit
  } else {
    const c = asRecord(r.commit)
    commitSha = str(c.sha ?? c.id)
    if (!message) message = str(asRecord(c.commit).message ?? c.message) || undefined
    createdAt = str(asRecord(c.commit).author?.date ?? c.created_at) || undefined
  }
  if (!createdAt && r.tagger) {
    const tagger = asRecord(r.tagger)
    createdAt = str(tagger.date) || undefined
    taggerName = str(tagger.name) || undefined
  }
  return {
    name,
    commitSha,
    message,
    createdAt,
    taggerName,
    htmlUrl: repoFullName ? webRepoUrl(repoFullName, `/tree/${encodeURIComponent(name)}`) : undefined,
  }
}

export function mapCommitFile(raw: unknown): CommitFile {
  const r = asRecord(raw)
  const statusRaw = str(r.status, 'modified').toLowerCase()
  const status = (['added', 'modified', 'removed', 'renamed', 'copied'].includes(statusRaw) ? statusRaw : statusRaw === 'changed' ? 'changed' : 'unknown') as CommitFile['status']
  return {
    filename: str(r.filename ?? r.new_path ?? r.path),
    previousFilename: str(r.previous_filename ?? r.old_path) || undefined,
    status,
    additions: num(r.additions) ?? 0,
    deletions: num(r.deletions) ?? 0,
    patch: str(r.patch) || undefined,
    rawUrl: str(r.raw_url) || undefined,
    blobUrl: str(r.blob_url) || undefined,
  }
}

export function mapCommit(raw: unknown, repoFullName = ''): Commit {
  const r = asRecord(raw)
  const sha = str(r.sha ?? r.id)
  const commitRaw = r.commit
  const c = typeof commitRaw === 'string' ? { message: commitRaw } : asRecord(commitRaw)
  const author = asRecord(c.author ?? r.author)
  const committer = asRecord(c.committer ?? r.committer)
  const parentsSource = Array.isArray(r.parents) && r.parents.length > 0 ? r.parents : asArray(c.parents)
  const parentShas = parentsSource
    .map((p: unknown) => (typeof p === 'string' ? p : str(asRecord(p).sha)))
    .filter(Boolean)
  const files = Array.isArray(r.files) ? r.files.map(mapCommitFile) : undefined
  const statsRaw = asRecord(r.stats)
  const stats = files
    ? {
        additions: num(statsRaw.additions) ?? files.reduce((sum, f) => sum + f.additions, 0),
        deletions: num(statsRaw.deletions) ?? files.reduce((sum, f) => sum + f.deletions, 0),
        total: num(statsRaw.total) ?? files.length,
      }
    : statsRaw.total !== undefined || statsRaw.additions !== undefined
      ? {
          additions: num(statsRaw.additions) ?? 0,
          deletions: num(statsRaw.deletions) ?? 0,
          total: num(statsRaw.total) ?? 0,
        }
      : undefined
  return {
    sha,
    repoFullName: repoFullName || undefined,
    message: str(c.message ?? r.message),
    authorName: str(author.name ?? author.login) || '—',
    authorEmail: str(author.email) || undefined,
    authoredAt: str(author.date ?? r.created_at) || undefined,
    committedAt: str(committer.date) || str(author.date) || undefined,
    committerName: str(committer.name) || undefined,
    committerEmail: str(committer.email) || undefined,
    parentShas,
    htmlUrl: str(r.html_url) || (repoFullName && sha ? webRepoUrl(repoFullName, `/commit/${sha}`) : undefined),
    stats,
    files,
  }
}

export function mapContent(raw: unknown): RepoContent {
  const r = asRecord(raw)
  const typeRaw = str(r.type, 'file').toLowerCase()
  const type = typeRaw === 'directory' || typeRaw === 'tree' ? 'dir' : typeRaw === 'file' || typeRaw === 'dir' ? typeRaw : typeRaw
  return {
    name: str(r.name),
    path: str(r.path),
    sha: str(r.sha ?? r.id),
    type,
    size: num(r.size),
    htmlUrl: str(r.html_url) || undefined,
    downloadUrl: str(r.download_url) || undefined,
    content: typeof r.content === 'string' ? r.content : undefined,
    encoding: str(r.encoding) || undefined,
    url: str(r.url) || undefined,
  }
}

export function mapLabel(raw: unknown): Label {
  const r = asRecord(raw)
  if (typeof raw === 'string') return { name: raw, color: '#909399' }
  return {
    name: str(r.name),
    color: normalizeHexColor(str(r.color)),
    description: str(r.description) || undefined,
  }
}

export function mapMilestone(raw: unknown): Milestone | null {
  const r = asRecord(raw)
  if (!r.number && !r.title && !r.id) return null
  return {
    id: num(r.id),
    number: num(r.number) ?? 0,
    title: str(r.title),
    description: str(r.description) || undefined,
    state: str(r.state) || undefined,
    dueOn: str(r.due_on) || undefined,
    htmlUrl: str(r.html_url) || undefined,
    openIssues: num(r.open_issues),
    closedIssues: num(r.closed_issues),
  }
}

export function mapIssue(raw: unknown, repoFullNameFallback = ''): Issue {
  const r = asRecord(raw)
  const repoRaw = asRecord(r.repository)
  const repoFullName = str(repoRaw.full_name) || repoFullNameFallback
  const number = str(r.number ?? r.ident ?? r.iid ?? r.id)
  const assigneeRaw = r.assignee && typeof r.assignee === 'object' ? r.assignee : null
  const assigneesRaw = Array.isArray(r.assignees) && r.assignees.length > 0 ? r.assignees : assigneeRaw ? [assigneeRaw] : []
  const htmlUrl = str(r.html_url) || (repoFullName ? webRepoUrl(repoFullName, `/issues/${number}`) : '')
  const stateDetail = asRecord(r.issue_state_detail)
  const typeDetail = asRecord(r.issue_type_detail)
  let pullRequest: Issue['pullRequest'] = null
  if (r.pull_request && typeof r.pull_request === 'object') {
    const pr = asRecord(r.pull_request)
    pullRequest = {
      url: str(pr.url) || undefined,
      htmlUrl: str(pr.html_url) || undefined,
      number: num(pr.number),
    }
  } else if (/\/pull\//.test(htmlUrl)) {
    pullRequest = { htmlUrl }
  }
  return {
    id: num(r.id) ?? 0,
    number,
    repoFullName,
    title: str(r.title),
    body: str(r.body ?? r.description),
    state: str(r.state, 'open'),
    stateRaw: str(r.state) || undefined,
    stateTitle: str(stateDetail.title) || undefined,
    author: mapUser(r.user ?? r.author ?? r.creator),
    labels: asArray(r.labels).map(mapLabel),
    assignees: assigneesRaw.map(mapUser),
    assignee: assigneeRaw ? mapUser(assigneeRaw) : null,
    milestone: r.milestone ? mapMilestone(r.milestone) : null,
    collaborators: Array.isArray(r.collaborators) ? r.collaborators.map(mapUser) : undefined,
    commentCount: num(r.comments) ?? num(r.comment_count) ?? 0,
    createdAt: str(r.created_at) || '',
    updatedAt: str(r.updated_at ?? r.created_at) || '',
    closedAt: str(r.closed_at ?? r.finished_at) || undefined,
    finishedAt: str(r.finished_at) || undefined,
    htmlUrl,
    pullRequest,
    issueType: str(typeDetail.title) || str(r.issue_type) || undefined,
    priority: str(r.priority) || undefined,
  }
}

export function mapIssueComment(raw: unknown): IssueComment {
  const r = asRecord(raw)
  return {
    id: num(r.id) ?? 0,
    body: str(r.body ?? r.content),
    user: mapUser(r.user ?? r.author),
    createdAt: str(r.created_at) || '',
    updatedAt: str(r.updated_at) || undefined,
    htmlUrl: str(r.html_url) || undefined,
  }
}

export function mapPull(raw: unknown, repoFullNameFallback = ''): PullRequest {
  const r = asRecord(raw)
  const repoRaw = asRecord(r.base?.repo ?? r.repository)
  const repoFullName = str(repoRaw.full_name) || repoFullNameFallback
  const head = typeof r.head === 'string' ? { ref: r.head } : asRecord(r.head)
  const base = typeof r.base === 'string' ? { ref: r.base } : asRecord(r.base)
  const sourceBranch = str(head.ref) || str(head.label).split(':').pop() || ''
  const targetBranch = str(base.ref) || str(base.label).split(':').pop() || ''
  const headLabel = str(head.label)
  const sourceRepo = str(asRecord(head.repo).full_name) || (headLabel.includes(':') ? headLabel.split(':')[0] : undefined)
  const targetRepo = str(asRecord(base.repo).full_name) || repoFullName || undefined
  const merged = !!r.merged_at || str(r.state) === 'merged'
  const state: PullRequest['state'] = merged ? 'merged' : str(r.state) === 'closed' ? 'closed' : 'open'
  const number = num(r.number ?? r.iid) ?? 0
  const mergeable = typeof r.mergeable === 'boolean' ? r.mergeable : null
  const refPullRequests = asArray(r.ref_pull_requests).map((x: unknown) => {
    const item = asRecord(x)
    return { number: num(item.number) ?? 0, title: str(item.title), state: str(item.state) }
  })
  return {
    id: num(r.id) ?? 0,
    number,
    repoFullName,
    title: str(r.title),
    body: str(r.body ?? r.description),
    state,
    draft: r.draft === true,
    sourceBranch,
    targetBranch,
    sourceRepo: sourceRepo || undefined,
    targetRepo: targetRepo || undefined,
    headSha: str(head.sha) || undefined,
    baseSha: str(base.sha) || undefined,
    author: mapUser(r.user ?? r.author),
    assignees: asArray(r.assignees).map(mapAssignee),
    testers: asArray(r.testers).map(mapAssignee),
    reviewers: asArray(r.reviewers ?? r.api_reviewers).map(mapAssignee),
    labels: asArray(r.labels).map(mapLabel),
    milestone: r.milestone ? mapMilestone(r.milestone) : null,
    mergeable,
    canMergeCheck: typeof r.can_merge_check === 'boolean' ? r.can_merge_check : null,
    mergeState: str(r.merge_status ?? r.merge_state) || undefined,
    commentCount: num(r.comments) ?? undefined,
    createdAt: str(r.created_at) || '',
    updatedAt: str(r.updated_at ?? r.created_at) || '',
    mergedAt: str(r.merged_at) || undefined,
    closedAt: str(r.closed_at) || undefined,
    htmlUrl: str(r.html_url) || (repoFullName ? webRepoUrl(repoFullName, `/pulls/${number}`) : ''),
    diffUrl: str(r.diff_url) || undefined,
    patchUrl: str(r.patch_url) || undefined,
    pruneBranch: bool(r.prune_branch),
    refPullRequests,
  }
}

export function mapPrFile(raw: unknown): PrFile {
  const r = asRecord(raw)
  return {
    sha: str(r.sha) || undefined,
    filename: str(r.filename),
    status: str(r.status, 'modified'),
    additions: num(r.additions) ?? 0,
    deletions: num(r.deletions) ?? 0,
    patch: str(r.patch) || undefined,
    rawUrl: str(r.raw_url) || undefined,
    blobUrl: str(r.blob_url) || undefined,
  }
}

export function mapPrComment(raw: unknown): PrComment {
  const r = asRecord(raw)
  return {
    id: num(r.id) ?? 0,
    body: str(r.body),
    user: mapUser(r.user ?? r.author),
    createdAt: str(r.created_at) || '',
    updatedAt: str(r.updated_at) || undefined,
    path: str(r.path) || undefined,
    position: num(r.position),
    newLine: num(r.new_line),
    commitId: str(r.commit_id) || undefined,
    commentType: str(r.comment_type) || undefined,
    resolved: bool(r.resolved),
    inReplyToId: num(r.in_reply_to_id),
    htmlUrl: str(r.html_url) || undefined,
  }
}

export function mapCheckRun(raw: unknown): CheckRun {
  const r = asRecord(raw)
  return {
    id: num(r.id) ?? 0,
    name: str(r.name),
    headSha: str(r.head_sha),
    status: str(r.status),
    conclusion: r.conclusion === null ? null : str(r.conclusion) || undefined,
    htmlUrl: str(r.html_url) || undefined,
    detailsUrl: str(r.details_url) || undefined,
    startedAt: str(r.started_at) || undefined,
    completedAt: str(r.completed_at) || undefined,
  }
}

export function mapReleaseAsset(raw: unknown): ReleaseAsset {
  const r = asRecord(raw)
  return {
    id: num(r.id) ?? 0,
    name: str(r.name),
    size: num(r.size) ?? 0,
    downloadCount: num(r.download_count ?? r.downloads),
    browserDownloadUrl: str(r.browser_download_url ?? r.download_url) || undefined,
    contentType: str(r.content_type ?? r.type) || undefined,
    uploader: r.uploader ? mapUser(r.uploader) : undefined,
  }
}

export function mapRelease(raw: unknown, repoFullName = ''): Release {
  const r = asRecord(raw)
  const tagName = str(r.tag_name)
  return {
    id: num(r.id) ?? 0,
    repoFullName,
    tagName,
    name: str(r.name) || tagName,
    body: str(r.body),
    draft: r.draft === true,
    prerelease: r.prerelease === true,
    targetCommitish: str(r.target_commitish) || undefined,
    author: mapUser(r.author ?? r.user),
    createdAt: str(r.created_at) || '',
    publishedAt: str(r.published_at ?? r.created_at) || undefined,
    assets: asArray(r.assets).map(mapReleaseAsset),
    htmlUrl: str(r.html_url) || (repoFullName ? webRepoUrl(repoFullName, `/releases/tag/${encodeURIComponent(tagName)}`) : undefined),
  }
}

export function mapSshKey(raw: unknown): SshKey {
  const r = asRecord(raw)
  return {
    id: num(r.id) ?? 0,
    title: str(r.title),
    key: str(r.key),
    fingerprint: str(r.fingerprint) || undefined,
    createdAt: str(r.created_at) || undefined,
    usageType: str(r.usage_type ?? r.usage) || undefined,
    htmlUrl: str(r.html_url) || undefined,
  }
}

export function mapCollaborator(raw: unknown): Collaborator {
  const r = asRecord(raw)
  const permRaw = r.permission
  const permission = typeof permRaw === 'string' ? permRaw : permRaw && typeof permRaw === 'object' ? str(asRecord(permRaw).permission ?? asRecord(permRaw).role) || undefined : undefined
  return {
    login: str(r.login ?? r.username),
    name: str(r.name) || undefined,
    avatarUrl: normalizeGiteeAssetUrl(r.avatar_url),
    htmlUrl: str(r.html_url) || undefined,
    permission: permission || undefined,
    rawPermission: typeof permRaw === 'string' ? permRaw : undefined,
    joinedAt: str(r.created_at ?? r.joined_at) || undefined,
  }
}

export function mapWebhook(raw: unknown): Webhook {
  const r = asRecord(raw)
  return {
    id: num(r.id) ?? 0,
    url: str(r.url),
    title: str(r.title) || undefined,
    createdAt: str(r.created_at) || undefined,
    pushEvents: r.push_events === true,
    tagPushEvents: r.tag_push_events === true,
    issuesEvents: r.issues_events === true,
    noteEvents: r.note_events === true,
    mergeRequestsEvents: r.merge_requests_events === true,
    result: r.result === null || r.result === undefined ? null : str(r.result),
    resultCode: num(r.result_code) ?? null,
    encryptionType: num(r.encryption_type),
  }
}

function extractNotificationNumber(url: string): number | undefined {
  const m = url.match(/\/(?:pulls|pull)\/(\d+)/)
  return m ? Number(m[1]) : undefined
}

export function normalizeNotificationType(rawType: string, content = ''): NotificationItem['type'] {
  const t = rawType.toLowerCase()
  if (/pull|merge_request/.test(t)) return 'pull_request'
  if (/release/.test(t)) return 'release'
  if (/mention/.test(t) || /@了你|@了您|mentioned you/.test(content)) return 'mention'
  if (/issue/.test(t)) return 'issue'
  if (/note|comment|reply/.test(t) || /评论|回复/.test(content)) return 'comment'
  return 'other'
}

export function mapNotification(raw: unknown, accountId: string): NotificationItem {
  const r = asRecord(raw)
  const subject = asRecord(r.subject)
  const repoRaw = asRecord(r.repository ?? r.project)
  const repoFullName = str(repoRaw.full_name) || undefined
  const content = str(r.content)
  const rawType = [str(r.type), str(subject.type)].filter(Boolean).join(' ')
  const htmlUrl = str(r.html_url ?? subject.url ?? subject.latest_comment_url) || undefined
  const urlForNumber = str(subject.url ?? subject.latest_comment_url ?? r.html_url)
  let repoFullNameResolved = repoFullName
  if (!repoFullNameResolved) {
    const repoMatch = (htmlUrl ?? '').match(/gitee\.com\/([^/]+)\/([^/]+)\/(?:issues|pulls?|releases)\//)
    if (repoMatch) repoFullNameResolved = `${repoMatch[1]}/${repoMatch[2]}`
  }
  const issueMatch = (htmlUrl ?? '').match(/\/(?:issues|issue)\/([A-Za-z0-9]+)/)
  return {
    id: str(r.id),
    accountId,
    type: normalizeNotificationType(rawType, content),
    rawType: rawType || undefined,
    title: str(subject.title) || str(content).slice(0, 80) || '—',
    content: content || undefined,
    repoFullName: repoFullNameResolved,
    number: extractNotificationNumber(urlForNumber),
    issueIdent: issueMatch ? issueMatch[1] : undefined,
    unread: r.unread !== false,
    mute: r.mute === true,
    createdAt: str(r.created_at ?? r.updated_at) || undefined,
    updatedAt: str(r.updated_at) || undefined,
    htmlUrl,
    actor: r.actor ? mapUser(r.actor) : undefined,
  }
}

export function mapSearchRepo(raw: unknown): SearchRepoResult {
  const repo = mapRepo(raw)
  return {
    id: repo.id,
    fullName: repo.fullName,
    owner: repo.owner,
    name: repo.name,
    description: repo.description,
    htmlUrl: repo.htmlUrl,
    language: repo.language,
    starCount: repo.starCount,
    forkCount: repo.forkCount,
    private: repo.private,
    fork: repo.fork,
    updatedAt: repo.updatedAt,
  }
}

export function mapSearchIssue(raw: unknown): SearchIssueResult {
  const r = asRecord(raw)
  const htmlUrl = str(r.html_url) || ''
  let repoFullName = str(asRecord(r.repository).full_name)
  if (!repoFullName) {
    const m = htmlUrl.match(/gitee\.com\/([^/]+)\/([^/]+)\/(?:issues|pulls?)\//)
    if (m) repoFullName = `${m[1]}/${m[2]}`
  }
  const isPr = !!r.pull_request || /\/pulls?\//.test(htmlUrl) || /pull/i.test(str(r.type))
  return {
    id: num(r.id) ?? 0,
    number: str(r.number ?? r.ident ?? r.id),
    repoFullName,
    title: str(r.title),
    state: str(r.state),
    isPullRequest: isPr,
    htmlUrl,
    author: r.user || r.author ? mapUser(r.user ?? r.author) : undefined,
    labels: asArray(r.labels).map(mapLabel),
    createdAt: parseDate(r.created_at) ? str(r.created_at) : undefined,
    updatedAt: parseDate(r.updated_at) ? str(r.updated_at) : undefined,
  }
}
