/**
 * 接口能力注册表。
 * 说明：以下 supported 标记基于 Gitee OpenAPI v5 swagger（/api/v5/swagger_doc，2026-12 抓取）核对；
 * 运行时若接口返回 404/405/403，也会按降级策略（网页打开 / 只读 / 隐藏）处理。
 */

export type CapabilityFallback = 'web-link' | 'readonly' | 'hidden' | 'manual'
export type PlatformName = 'web' | 'desktop' | 'android'

export interface FeatureCapability {
  key: string
  supported: boolean
  verifiedAt?: string
  requiredScope?: string[]
  fallback?: CapabilityFallback
  platforms?: PlatformName[]
  notes?: string
}

export const CAPABILITIES: Record<string, FeatureCapability> = {
  'repo.create': { key: 'repo.create', supported: true, requiredScope: ['projects'], notes: 'POST /user/repos' },
  'repo.update': { key: 'repo.update', supported: true, requiredScope: ['projects'], notes: 'PATCH /repos/{owner}/{repo}' },
  'repo.subscription': { key: 'repo.subscription', supported: true, requiredScope: ['projects'], notes: 'PUT/DELETE /user/subscriptions/{owner}/{repo}' },
  'repo.forkSync': {
    key: 'repo.forkSync',
    supported: true,
    fallback: 'web-link',
    notes: '使用 parent 信息与 compare 接口估算领先/落后；跨 Fork 同步操作仍需网页或本地 Git',
  },
  'branch.create': { key: 'branch.create', supported: true, requiredScope: ['projects'], notes: 'POST /repos/{owner}/{repo}/branches' },
  'branch.delete': { key: 'branch.delete', supported: false, fallback: 'web-link', notes: 'OpenAPI v5 swagger 未提供删除分支端点，保留网页入口' },
  'branch.protection': {
    key: 'branch.protection',
    supported: true,
    verifiedAt: '2026-12-24',
    requiredScope: ['projects'],
    notes: '支持设置/取消分支保护与保护规则新建、更新、删除；接口不提供规则列表查询，列表来自 branches[].protected',
  },
  'tag.create': { key: 'tag.create', supported: true, requiredScope: ['projects'], notes: 'POST /repos/{owner}/{repo}/tags' },
  'tag.delete': { key: 'tag.delete', supported: false, fallback: 'web-link', notes: 'OpenAPI v5 swagger 未提供删除标签端点' },
  'file.create': { key: 'file.create', supported: true, requiredScope: ['projects'], notes: 'POST /repos/{owner}/{repo}/contents/{path}' },
  'file.update': { key: 'file.update', supported: true, requiredScope: ['projects'], notes: 'PUT /repos/{owner}/{repo}/contents/{path}（需要最新 sha）' },
  'file.delete': { key: 'file.delete', supported: true, requiredScope: ['projects'], notes: 'DELETE /repos/{owner}/{repo}/contents/{path}' },
  'file.archive': { key: 'file.archive', supported: true, requiredScope: ['projects'], notes: 'GET /repos/{owner}/{repo}/zipball?expected_path=' },
  'issue.create': { key: 'issue.create', supported: true, requiredScope: ['issues'], notes: 'POST /repos/{owner}/issues（repo 在表单参数中）' },
  'issue.update': { key: 'issue.update', supported: true, requiredScope: ['issues'], notes: 'PATCH /repos/{owner}/issues/{number}' },
  'issue.attachUpload': {
    key: 'issue.attachUpload',
    supported: false,
    fallback: 'manual',
    notes: 'OpenAPI v5 未提供 Issue 评论附件上传端点，界面提供复制图片链接与网页上传指引',
  },
  'issue.watch': { key: 'issue.watch', supported: false, fallback: 'web-link', notes: '无 Issue 订阅端点，使用通知轮询与网页入口' },
  'issue.milestone': { key: 'issue.milestone', supported: true, requiredScope: ['issues'], notes: 'GET/POST/PATCH/DELETE /repos/{owner}/{repo}/milestones' },
  'issue.labels': { key: 'issue.labels', supported: true, requiredScope: ['issues'], notes: 'GET/POST/PATCH/DELETE /repos/{owner}/{repo}/labels' },
  'pr.create': { key: 'pr.create', supported: true, requiredScope: ['pull_requests'], notes: 'POST /repos/{owner}/{repo}/pulls' },
  'pr.merge': { key: 'pr.merge', supported: true, requiredScope: ['pull_requests'], notes: 'PUT /repos/{owner}/{repo}/pulls/{number}/merge' },
  'pr.inlineComment': {
    key: 'pr.inlineComment',
    supported: true,
    requiredScope: ['pull_requests'],
    notes: 'POST /pulls/{number}/comments 支持 path/position/commit_id；若服务端忽略或拒绝则降级为普通评论',
  },
  'pr.review': {
    key: 'pr.review',
    supported: true,
    requiredScope: ['pull_requests'],
    notes: 'POST /pulls/{number}/review 与 /test；审查状态来自 assignees/testers 的 accept 字段',
  },
  'pr.checks': { key: 'pr.checks', supported: true, requiredScope: ['pull_requests'], notes: 'GET /repos/{owner}/{repo}/commits/{ref}/check-runs' },
  'pr.linkedIssues': { key: 'pr.linkedIssues', supported: true, requiredScope: ['pull_requests'], notes: 'GET /pulls/{number}/issues' },
  'pr.forkSync': { key: 'pr.forkSync', supported: false, fallback: 'web-link', notes: '跨 Fork 同步上游无直接接口，提供网页或本地 Git 指引' },
  'release.draft': { key: 'release.draft', supported: false, fallback: 'hidden', notes: 'Gitee Release 模型无 draft 字段，仅支持 prerelease' },
  'release.upload': { key: 'release.upload', supported: true, requiredScope: ['projects'], notes: 'POST /releases/{release_id}/attach_files (multipart)' },
  'release.deleteTagWithRelease': { key: 'release.deleteTagWithRelease', supported: false, fallback: 'web-link', notes: '删除 Release 不会删除标签，标签删除需网页操作' },
  'collaborator.manage': { key: 'collaborator.manage', supported: true, requiredScope: ['projects'], notes: 'GET/PUT/DELETE /repos/{owner}/{repo}/collaborators' },
  'webhook.manage': { key: 'webhook.manage', supported: true, requiredScope: ['hook'], notes: 'GET/POST/PATCH/DELETE /repos/{owner}/{repo}/hooks' },
  'webhook.test': { key: 'webhook.test', supported: true, requiredScope: ['hook'], notes: 'POST /repos/{owner}/{repo}/hooks/{id}/tests' },
  'sshKey.manage': { key: 'sshKey.manage', supported: true, requiredScope: ['keys'], notes: 'GET/POST/DELETE /user/keys' },
  'ssh.localKey': { key: 'ssh.localKey', supported: true, platforms: ['desktop'], fallback: 'manual', notes: '仅桌面端可读取本地私钥并执行 ssh 测试' },
  'git.local': { key: 'git.local', supported: true, platforms: ['desktop'], fallback: 'manual', notes: '仅桌面端（Electron 主进程）执行本地 Git' },
  'download.resume': { key: 'download.resume', supported: true, platforms: ['desktop'], fallback: 'manual', notes: '桌面端主进程支持 Range 续传；Web 端由浏览器下载，失败后重试重新下载' },
  'notification.threads': { key: 'notification.threads', supported: true, requiredScope: ['user_info'], notes: 'GET /notifications/threads、PUT /notifications/threads、PATCH /notifications/threads/{id}' },
  'notification.realtime': { key: 'notification.realtime', supported: false, fallback: 'manual', notes: '无 WebSocket/推送端点，采用前台轮询；移动端推送需后端服务' },
  'search.repos': { key: 'search.repos', supported: true, requiredScope: ['projects'], notes: 'GET /search/repositories' },
  'search.issues': { key: 'search.issues', supported: true, requiredScope: ['issues'], notes: 'GET /search/issues' },
  'search.code': { key: 'search.code', supported: false, fallback: 'web-link', notes: 'OpenAPI v5 无代码搜索端点，提供网页搜索跳转' },
  'search.commits': { key: 'search.commits', supported: false, fallback: 'manual', notes: '无提交搜索端点，使用选定仓库的提交列表接口筛选（最多加载若干页）' },
  'search.users': { key: 'search.users', supported: true, notes: 'GET /search/users' },
  'oauth.authorize': { key: 'oauth.authorize', supported: true, requiredScope: [], notes: 'OAuth2 授权码模式；回调地址需在 Gitee 第三方应用设置中登记' },
  'giteeGo': { key: 'giteeGo', supported: false, fallback: 'web-link', notes: 'Gitee Go 属于后续迭代范围，第一期仅提供网页入口' },
  'android.native': { key: 'android.native', supported: true, platforms: ['android'], notes: 'Android WebView 壳提供下载、分享、生物识别、安全存储等受限桥接' },
}

export function getCapability(key: string): FeatureCapability | undefined {
  return CAPABILITIES[key]
}

export function isSupported(key: string, platform?: PlatformName): boolean {
  const cap = CAPABILITIES[key]
  if (!cap) return false
  if (cap.platforms && platform && !cap.platforms.includes(platform)) return false
  return cap.supported
}

export function unsupportedFallback(key: string): CapabilityFallback {
  return CAPABILITIES[key]?.fallback ?? 'manual'
}
