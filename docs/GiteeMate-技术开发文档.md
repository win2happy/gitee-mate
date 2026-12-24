# GiteeMate 技术开发文档

> 项目名称：GiteeMate  
> 仓库名称：`gitee-mate`  
> 文档版本：v0.1.0  
> 文档状态：技术方案评审稿  
> 配套文档：《GiteeMate 产品需求文档》

---

## 1. 文档目的

本文档用于指导 GiteeMate 的架构设计、接口封装、数据存储、安全实现、三端适配、本地 Git 执行、下载任务、测试、构建和发布。

文档中的技术选型是建议方案，不是唯一方案。实际开发时应根据团队技术栈、目标平台、包体积、维护成本和 Gitee 接口验证结果调整，但必须保留以下核心边界：

- 多账号数据隔离。
- Token、SSH 私钥和备份数据加密。
- Web 端不直接执行本地 Git。
- 桌面端通过受控桥接执行 Git。
- Android 端通过原生桥接处理下载、文件保存和系统能力。
- Gitee 接口能力通过适配层封装，不把未验证字段硬编码到业务页面。

---

## 2. 项目目标与范围

### 2.1 技术目标

1. 支持多 Gitee 账号添加、切换、校验、缓存和安全删除。
2. 支持仓库、分支、标签、提交、文件、Issue、PR、Release、SSH Key、协作者和 Webhook 等模块。
3. 桌面端支持本地仓库关联、Git 克隆、拉取、提交、推送、分支切换和差异查看。
4. 移动端支持仓库浏览、文件下载、断点续传、系统分享和基础通知。
5. 建立统一的请求、缓存、错误、日志、权限和审计体系。
6. 支持后续接入 Gitee Go、通知推送、代码搜索、备份恢复和自动更新。

### 2.2 首期范围

- Web、Windows 桌面端和 Android 移动端的基础框架。
- Token 或 OAuth 授权、账号管理和全局状态。
- 仓库、分支、提交、文件、Issue、PR、Release 浏览与基础写操作。
- Release 资产和文件下载。
- 桌面端 Git 工作区。
- 本地缓存、日志、应用锁和敏感信息脱敏。
- 基础自动化测试、构建和发布流水线。

### 2.3 非目标

- 不实现绕过 Gitee 权限、限流或安全策略的功能。
- 不提供账号共享、Token 转售、批量刷量或违规爬虫。
- 不在纯 Web 页面中读取用户本地文件系统、执行系统命令或保存 SSH 私钥。
- 不在第一期承诺所有 Gitee 企业版、CI、Webhook 和高级 Review 能力。
- 不复制任何参考项目的源码、图标、界面素材、专属文案或未授权实现。

---

## 3. 总体架构

### 3.1 架构图

```text
┌──────────────────────────────────────────────────────┐
│                    客户端视图层                       │
│  Web / Electron Renderer / Android WebView            │
│  Vue 3 + TypeScript + Vite + Pinia + Vue Router       │
└───────────────┬───────────────────────┬──────────────┘
                │                       │
┌───────────────▼───────────────────────▼──────────────┐
│                    应用领域层                         │
│  Account / Repo / Commit / File / Issue / PR /       │
│  Release / Download / Git / Notification / Setting   │
└───────────────┬───────────────────────┬──────────────┘
                │                       │
┌───────────────▼───────────────────────▼──────────────┐
│                  基础设施与适配层                      │
│  Gitee API Client / Cache / Crypto / Logger /         │
│  Downloader / GitBridge / FileBridge / SecureStore    │
└───────────────┬───────────────────────┬──────────────┘
                │                       │
┌───────────────▼──────────────┐ ┌──────▼──────────────┐
│        Gitee OpenAPI v5       │ │ 本地操作系统能力     │
│  https://gitee.com/api/v5      │ │ Git / FS / SSH /    │
│                               │ │ 下载器 / 通知 / 密钥 │
└───────────────────────────────┘ └─────────────────────┘
```

### 3.2 分层职责

| 层级 | 职责 | 不允许做的事 |
|---|---|---|
| View 视图层 | 页面渲染、交互、表单校验、加载和错误状态 | 不直接拼接 API URL，不保存原始 Token |
| Store 状态层 | 账号、仓库、缓存、下载任务、主题和设置状态 | 不直接执行复杂 Git 命令或加密逻辑 |
| Domain 领域层 | 业务规则、权限判断、分页合并、数据转换、操作编排 | 不依赖具体 UI 组件库 |
| API 适配层 | 请求、鉴权、限流、重试、错误码、字段映射 | 不把未经验证的接口字段当成稳定契约 |
| Platform 平台层 | Electron/Android/Web 桥接、文件、下载、Git、安全存储 | 不包含核心业务规则 |
| Storage 存储层 | 配置、缓存、索引、日志、下载任务和加密数据 | 不向页面暴露明文敏感数据 |

### 3.3 平台边界

#### Web

- 使用浏览器 Fetch、IndexedDB、LocalStorage、File System Access API 等标准能力。
- 可浏览 Gitee 数据、复制内容、触发下载和使用网页跳转。
- 不能直接执行本地 Git、读取 SSH 私钥、访问任意目录或进行系统级断点续传。
- 下载能力受浏览器、跨域、Blob URL、移动端浏览器和文件系统限制。

#### Windows 桌面端

- 建议采用 Electron 或 Tauri 承载 Web 前端。
- 主进程负责文件系统、子进程、Git、安全存储、自动更新、系统通知和下载。
- Renderer 进程不直接访问 Node API，所有能力通过受控 IPC 或 Command 暴露。
- Git 操作应使用参数数组启动进程，避免字符串拼接。

#### Android 移动端

- 第一期建议使用 WebView 承载同一套前端，通过原生 Bridge 提供文件保存、下载、通知、生物识别和系统分享。
- 不建议在第一期内置完整 Git 客户端；如后续支持，应单独评估 JGit、libgit2 或原生实现。
- 下载任务应优先使用系统下载器、前台服务或 WorkManager 等平台机制。
- Android 后台限制、存储权限、文件访问和应用商店政策需单独适配。

---

## 4. 推荐技术选型

### 4.1 前端基础

| 类别 | 建议选型 | 说明 |
|---|---|---|
| 框架 | Vue 3 + TypeScript | 生态成熟，适合中后台和多端界面 |
| 构建 | Vite | 开发速度和构建体验较好 |
| 状态管理 | Pinia | 账号、仓库、下载任务和 UI 状态集中管理 |
| 路由 | Vue Router | 仓库详情、Issue、PR、设置等页面导航 |
| HTTP | Axios 或原生 Fetch 封装 | 统一拦截、重试、取消、限流和错误转换 |
| 桌面 UI | Element Plus | 适合桌面端表格、表单、弹窗和复杂管理界面 |
| 移动 UI | Vant 或等价组件库 | 适合移动端列表、表单、导航和反馈组件 |
| 代码高亮 | Shiki、Prism 或 highlight.js | 按需加载语言包，避免首屏体积过大 |
| Markdown | markdown-it 或等价方案 | 必须配合 DOMPurify 等净化工具 |
| 虚拟列表 | vue-virtual-scroller 或等价方案 | 处理长提交、文件、Issue 和 PR 列表 |
| 本地数据库 | IndexedDB + Dexie 或等价封装 | 缓存仓库、提交、日志和下载任务 |
| 测试 | Vitest、Vue Test Utils、Playwright | 单元、组件和端到端测试 |

### 4.2 桌面端

#### 方案 A：Electron

优点：

- Web 技术栈复用度高。
- Node 生态成熟，Git 子进程、文件系统、自动更新和系统集成容易实现。
- 文档和社区资源丰富。

缺点：

- 安装包和内存占用较大。
- 需要重点处理安全沙箱、IPC 白名单、自动更新和代码签名。

#### 方案 B：Tauri

优点：

- 包体积和内存占用通常更小。
- Rust 侧可提供更安全的系统能力和命令隔离。

缺点：

- 需要 Rust 能力，构建环境、原生依赖和自动更新配置更复杂。
- Git 子进程、系统通知和签名发布需要额外验证。

> 建议：如果团队以 Web/TypeScript 为主，首期可选择 Electron；如果更关注包体积和安全边界，可评估 Tauri。无论选择哪种方案，都应保持前端业务层与平台桥接层分离。

### 4.3 Android

第一期推荐：

- Kotlin 原生壳 + WebView。
- JavaScript Bridge 暴露受限能力。
- Android DownloadManager、前台服务或 OkHttp 下载器处理文件。
- BiometricPrompt 实现应用锁。
- FileProvider 实现文件分享和安装。

如果后续需要更原生的移动端体验，可将仓库列表、Issue、PR、下载任务等高频页面逐步迁移到 Jetpack Compose，但不建议在第一期同时重写全部界面。

### 4.4 后端与同步

GiteeMate 第一期建议为纯本地应用，不强制建设后端。

如果后续提供云端备份、多设备同步、账号代理或推送服务，应单独设计：

- 用户认证与数据所有权。
- 端到端加密或服务端加密方案。
- 服务端是否保存 Gitee Token。
- 数据留存、删除、审计和合规政策。
- 接口限流、密钥轮换、日志脱敏和漏洞响应。

在没有明确后端需求前，不应把 Token 上传到第三方服务器。

---

## 5. 工程结构

建议仓库结构如下：

```text
gitee-mate/
├── apps/
│   ├── web/                    # Web 应用
│   ├── desktop/                # Electron 或 Tauri 桌面壳
│   └── android/                # Android 原生壳，可选
├── packages/
│   ├── shared/                 # 类型、常量、工具、错误码
│   ├── api/                    # Gitee API Client、DTO、适配器
│   ├── domain/                 # 账号、仓库、Issue、PR 等业务逻辑
│   ├── storage/                 # IndexedDB、加密存储、缓存策略
│   ├── ui/                     # 共享组件、主题、Markdown、代码高亮
│   ├── downloader/             # 下载任务、断点续传、校验
│   ├── git-bridge/             # Git 命令构造、执行、解析、超时
│   └── platform/               # Web/Electron/Android 平台适配
├── docs/
│   ├── prd.md
│   ├── technical-design.md
│   ├── api-verification.md
│   ├── security.md
│   └── release-checklist.md
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── scripts/
│   ├── build/
│   ├── release/
│   └── security/
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── vite.config.ts
└── README.md
```

### 5.1 模块依赖规则

```text
View -> Store -> Domain -> API / Storage / Platform
```

- `apps/*` 只负责组装和平台入口。
- `packages/domain` 不依赖 Vue、Electron、Android 或浏览器 API。
- `packages/api` 只负责 Gitee 请求、DTO 和错误转换。
- `packages/platform` 负责实现文件、下载、Git、安全存储等能力。
- `packages/shared` 不包含业务逻辑，只放类型、常量、工具函数和错误码。

### 5.2 命名规范

| 类型 | 规范 | 示例 |
|---|---|---|
| 仓库名 | 小写、连字符 | `gitee-mate` |
| 包名 | `@gitee-mate/xxx` | `@gitee-mate/api` |
| Vue 组件 | PascalCase | `RepoCard.vue` |
| 组合式函数 | `useXxx` | `useRepoList.ts` |
| TypeScript 类型 | PascalCase | `GiteeRepo` |
| API 函数 | 动词 + 资源 | `fetchRepoList` |
| 数据库表 | 蛇形或复数 | `repos`, `issue_comments` |
| 本地存储键 | `gitee-mate:domain:key` | `gitee-mate:account:v1` |
| 错误码 | 模块前缀 + 编号 | `AUTH_TOKEN_INVALID` |

---

## 6. Gitee API 接入设计

### 6.1 基础配置

```ts
export const GITEE_API_BASE = 'https://gitee.com/api/v5'

export interface GiteeClientConfig {
  baseURL?: string
  token: string
  timeout?: number
  maxRetries?: number
  retryOnRateLimit?: boolean
  userAgent?: string
}
```

请求头建议：

```http
Accept: application/json
Authorization: Bearer <token>
User-Agent: GiteeMate/<version>
```

是否同时支持通过 `access_token` 查询参数传递，应根据 Gitee 官方文档和实际接口测试决定。日志中禁止记录完整认证信息。

### 6.2 统一响应模型

```ts
export interface ApiEnvelope<T> {
  data: T
  status: number
  requestId?: string
  rateLimit?: RateLimitInfo
  cached?: boolean
}

export interface RateLimitInfo {
  limit?: number
  remaining?: number
  resetAt?: number
  source: 'header' | 'unknown'
}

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
  | 'UNKNOWN'
```

### 6.3 错误转换

```ts
export class GiteeApiError extends Error {
  code: ApiErrorCode
  status?: number
  statusText?: string
  requestId?: string
  retryable: boolean
  raw?: unknown

  constructor(options: {
    code: ApiErrorCode
    message: string
    status?: number
    statusText?: string
    requestId?: string
    retryable?: boolean
    raw?: unknown
  }) {
    super(options.message)
    this.name = 'GiteeApiError'
    this.code = options.code
    this.status = options.status
    this.statusText = options.statusText
    this.requestId = options.requestId
    this.retryable = options.retryable ?? false
    this.raw = options.raw
  }
}
```

状态码建议映射：

| 状态码/场景 | 错误码 | 处理策略 |
|---|---|---|
| 网络中断、DNS、连接失败 | `NETWORK_ERROR` | 可重试，展示离线状态 |
| 请求超时 | `TIMEOUT` | 有限重试，允许取消 |
| 401 | `AUTH_INVALID` | 标记 Token 失效，要求重新授权 |
| 403 | `FORBIDDEN` 或 `AUTH_SCOPE_INSUFFICIENT` | 区分无权限、scope 不足和限流 |
| 404 | `NOT_FOUND` | 提示仓库、资源不存在或无权限 |
| 409/422 | `CONFLICT`/`VALIDATION_ERROR` | 不自动重试，展示字段或冲突信息 |
| 429 | `RATE_LIMITED` | 按 `Retry-After` 或指数退避处理 |
| 5xx | `SERVER_ERROR` | 有限重试，超过次数后提示稍后再试 |

### 6.4 请求拦截、重试与取消

```ts
async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), options.timeout ?? 15000)

  try {
    const response = await fetch(buildURL(path, options.query), {
      method: options.method ?? 'GET',
      headers: buildHeaders(options.token),
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    })

    if (!response.ok) {
      throw await normalizeError(response)
    }

    return parseResponse<T>(response)
  } finally {
    clearTimeout(timeoutId)
  }
}
```

重试策略：

- 只对网络错误、超时、429 和部分 5xx 重试。
- 写操作默认不自动重试，除非确认请求幂等。
- 重试次数建议为 2～3 次。
- 退避时间使用指数增长并加入随机抖动。
- 429 优先使用 `Retry-After`，没有该头时使用退避。
- 用户切换账号、离开页面或取消任务时应中止请求。

### 6.5 分页

Gitee 列表接口通常使用 `page` 和 `per_page`，具体参数以官方文档为准。

```ts
export interface PageParams {
  page: number
  per_page: number
}

export interface Paginated<T> {
  items: T[]
  page: number
  perPage: number
  hasNext: boolean
  total?: number
}
```

分页要求：

- 每个账号、仓库和筛选条件独立维护分页游标。
- 切换筛选条件时重置到第一页。
- 并发翻页需防止乱序覆盖。
- 对没有 `total` 的接口，通过返回数量是否等于 `per_page` 判断是否可能存在下一页。
- 提供“加载更多”和“跳回顶部”，不一次性加载全部数据。

### 6.6 接口能力注册表

由于 Gitee 不同版本、组织权限和企业版能力存在差异，建议建立能力注册表：

```ts
export interface FeatureCapability {
  key: string
  supported: boolean
  verifiedAt?: string
  requiredScope?: string[]
  minApiVersion?: string
  fallback?: 'web-link' | 'readonly' | 'hidden' | 'manual'
  notes?: string
}
```

示例：

```ts
export const capabilities: Record<string, FeatureCapability> = {
  'repo.create': {
    key: 'repo.create',
    supported: true,
    requiredScope: ['projects'],
    fallback: 'web-link',
  },
  'pr.review': {
    key: 'pr.review',
    supported: false,
    fallback: 'web-link',
    notes: '需通过真实接口验证 Review、行内评论和状态字段。',
  },
  'gitee-go.runs': {
    key: 'gitee-go.runs',
    supported: false,
    fallback: 'web-link',
    notes: '需验证工作流、运行、日志、产物、触发和权限。',
  },
}
```

UI 不直接根据“接口文档写了”判断按钮可用，而应结合：

1. 能力注册表。
2. 当前账号 scope。
3. 仓库权限。
4. Gitee 返回的资源字段。
5. 功能开关和灰度配置。

### 6.7 账号隔离的 API Client

```ts
class AccountScopedApiClient {
  constructor(private accountId: string) {}

  async fetchRepoList(params: RepoQuery) {
    const token = await tokenStore.getToken(this.accountId)
    return giteeClient.get('/user/repos', {
      token,
      query: params,
      accountId: this.accountId,
    })
  }
}
```

所有请求必须携带 `accountId`，缓存键、日志、取消控制器和限流队列均按账号隔离。

---

## 7. 核心数据模型

以下模型为应用内部统一模型，不要求与 Gitee 原始 JSON 完全一致。Gitee DTO 应在 API 层转换。

### 7.1 Account

```ts
interface Account {
  id: string
  login: string
  name?: string
  avatarUrl?: string
  email?: string
  scopes: string[]
  status: 'active' | 'invalid' | 'scope_insufficient' | 'rate_limited' | 'unknown'
  lastVerifiedAt?: string
  createdAt: string
  updatedAt: string
  note?: string
  groupId?: string
}
```

Token 不进入普通 `Account` 序列化对象，应单独保存在安全存储中。

### 7.2 Repo

```ts
interface Repo {
  id: number
  accountId: string
  owner: string
  name: string
  fullName: string
  description?: string
  htmlUrl: string
  sshUrl?: string
  cloneUrl?: string
  defaultBranch: string
  language?: string
  private: boolean
  fork: boolean
  archived: boolean
  organization?: string
  starCount?: number
  forkCount?: number
  openIssuesCount?: number
  pushedAt?: string
  updatedAt?: string
  createdAt?: string
  permission?: RepoPermission
}
```

### 7.3 Branch、Tag、Commit

```ts
interface Branch {
  name: string
  commitSha: string
  protected: boolean
  default?: boolean
  htmlUrl?: string
}

interface Tag {
  name: string
  commitSha: string
  message?: string
  htmlUrl?: string
}

interface Commit {
  sha: string
  accountId: string
  repoFullName: string
  message: string
  authorName: string
  authorEmail?: string
  authoredAt: string
  committedAt?: string
  parentShas: string[]
  stats?: CommitStats
  files?: CommitFile[]
}

interface CommitFile {
  filename: string
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied'
  additions: number
  deletions: number
  patch?: string
  rawUrl?: string
}
```

### 7.4 Issue 与 Pull Request

```ts
interface Issue {
  id: number
  number: number
  repoFullName: string
  title: string
  body?: string
  state: 'open' | 'closed'
  author: GiteeUser
  labels: Label[]
  assignees: GiteeUser[]
  milestone?: Milestone
  commentCount: number
  createdAt: string
  updatedAt: string
  closedAt?: string
  htmlUrl: string
}

interface PullRequest {
  id: number
  number: number
  repoFullName: string
  title: string
  body?: string
  state: 'open' | 'closed' | 'merged'
  draft?: boolean
  sourceBranch: string
  targetBranch: string
  sourceRepo?: string
  targetRepo?: string
  author: GiteeUser
  mergeable?: boolean | null
  mergeState?: string
  commentCount: number
  reviewState?: string
  checks?: CheckStatus[]
  createdAt: string
  updatedAt: string
  mergedAt?: string
  htmlUrl: string
}
```

### 7.5 Release 与 Asset

```ts
interface Release {
  id: number
  repoFullName: string
  tagName: string
  name: string
  body?: string
  draft: boolean
  prerelease: boolean
  author: GiteeUser
  createdAt: string
  publishedAt?: string
  assets: ReleaseAsset[]
  htmlUrl: string
}

interface ReleaseAsset {
  id: number
  name: string
  size: number
  downloadCount?: number
  browserDownloadUrl?: string
  contentType?: string
  expiresAt?: string
}
```

### 7.6 LocalRepo

```ts
interface LocalRepo {
  id: string
  accountId: string
  repoFullName: string
  localPath: string
  remoteUrl?: string
  sshUrl?: string
  defaultBranch?: string
  lastOpenedAt?: string
  linkedAt: string
  gitVersion?: string
  status?: LocalGitStatus
}

interface LocalGitStatus {
  branch: string
  ahead: number
  behind: number
  staged: number
  modified: number
  untracked: number
  conflicted: number
  dirty: boolean
  fetchedAt?: string
}
```

### 7.7 DownloadTask

```ts
interface DownloadTask {
  id: string
  accountId?: string
  repoFullName?: string
  sourceType: 'release-asset' | 'file' | 'archive' | 'unknown'
  url: string
  fileName: string
  targetPath: string
  totalBytes?: number
  downloadedBytes: number
  status: 'queued' | 'downloading' | 'paused' | 'success' | 'failed' | 'canceled'
  supportsRange: boolean
  contentType?: string
  errorCode?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
  completedAt?: string
  checksum?: string
}
```

---

## 8. 缓存与本地存储

### 8.1 存储分层

| 数据 | 存储位置 | 原因 |
|---|---|---|
| Token、SSH 私钥、应用锁密码 | 系统密钥链或加密存储 | 敏感数据不能明文落普通数据库 |
| 账号资料、分组、备注 | IndexedDB 或 SQLite | 支持查询、索引和迁移 |
| 仓库、分支、提交、Issue、PR | IndexedDB/SQLite | 数据量大，需要分页和索引 |
| 下载任务 | IndexedDB/SQLite | 需要持久化进度和重试 |
| 操作日志 | 文件或 IndexedDB | 支持轮转、导出和脱敏 |
| UI 偏好 | LocalStorage 或设置表 | 读写频繁、体积小 |
| 大文件、diff、临时下载分片 | 文件系统或 IndexedDB | 避免内存膨胀 |

### 8.2 缓存键

```text
gitee-mate:v1:{accountId}:{resource}:{repoFullName}:{queryHash}
```

示例：

```text
gitee-mate:v1:acc_123:repos:owner/repo:page=1&per_page=30
gitee-mate:v1:acc_123:issues:owner/repo:state=open&page=1
gitee-mate:v1:acc_123:commits:owner/repo:sha=main
```

缓存值：

```ts
interface CacheEntry<T> {
  key: string
  data: T
  createdAt: number
  expiresAt: number
  etag?: string
  version: number
  accountId: string
}
```

### 8.3 过期策略

- 仓库列表：短时间缓存，用户手动刷新或写操作后失效。
- 仓库详情：可缓存 1～5 分钟，进入页面时后台校验。
- Issue/PR：列表缓存较短，详情可在评论、状态变更后立即失效。
- 提交和文件：历史数据可较长时间缓存，但分支引用变化后需刷新。
- Release 资产下载地址：可能过期，使用前重新获取。
- 通知：按未读状态和轮询间隔刷新。

### 8.4 失效策略

写操作成功后，应精确失效相关缓存：

- 创建、关闭、评论 Issue：失效 Issue 列表、详情、评论和仓库统计。
- 创建、合并、关闭 PR：失效 PR 列表、详情、提交、文件和仓库统计。
- 创建或更新 Release：失效 Release 列表、详情和资产地址。
- 创建或更新文件：失效文件树、文件内容、提交列表和仓库详情。
- 推送本地代码：失效远端分支、提交和工作区状态。
- 删除账号：清除该账号全部缓存、索引、下载任务和本地关联。

### 8.5 数据库迁移

数据库需要 `schemaVersion`。升级时采用顺序迁移：

```ts
const migrations = [
  {
    version: 1,
    up: async (db) => {
      await db.createObjectStore('accounts', { keyPath: 'id' })
    },
  },
  {
    version: 2,
    up: async (db) => {
      await db.createObjectStore('repos', { keyPath: 'id' })
      await db.createIndex('repos', 'accountId', { unique: false })
    },
  },
]
```

迁移前应备份关键数据；迁移失败时保留原数据库并提示用户恢复备份。

---

## 9. 安全设计

### 9.1 敏感数据分类

| 数据 | 敏感级别 | 存储要求 |
|---|---|---|
| Gitee Token | 极高 | 系统密钥链或 AES-GCM 加密 |
| SSH 私钥 | 极高 | 尽量不保存；必须保存时使用安全存储或用户口令加密 |
| 私钥口令 | 极高 | 不写入日志、导出文件或普通配置 |
| 应用锁 PIN/密码 | 高 | 使用哈希或系统生物识别，不保存明文 |
| Webhook 密钥 | 高 | 加密存储，仅创建/重置时完整展示 |
| 账号邮箱、头像、备注 | 中 | 本地存储，导出时可选择是否包含 |
| 仓库私有路径和名称 | 中 | 日志脱敏，诊断包由用户确认 |
| 操作日志 | 中 | 自动脱敏，支持清理和轮转 |

### 9.2 加密方案

推荐：

- 桌面端优先使用 Electron `safeStorage`、系统 Keychain、Credential Manager 或等价能力。
- Android 使用 EncryptedSharedPreferences、Keystore 或等价方案。
- Web 端若必须保存敏感数据，可使用 Web Crypto API 实现 AES-GCM，并由用户口令或设备密钥派生密钥。
- 不建议仅使用 Base64、URL 编码或简单异或作为加密。

AES-GCM 数据结构示例：

```ts
interface EncryptedPayload {
  algorithm: 'AES-GCM'
  version: number
  iv: string
  ciphertext: string
  tag: string
  keyId?: string
}
```

### 9.3 日志脱敏

需要脱敏的字段：

```ts
const SENSITIVE_KEYS = [
  'access_token',
  'token',
  'authorization',
  'password',
  'passwd',
  'secret',
  'private_key',
  'ssh_key',
  'api_key',
  'refresh_token',
  'client_secret',
]
```

脱敏规则：

- Token 只保留前 4 位和后 4 位，例如 `gitee_****abcd`。
- Authorization 头整体替换为 `Bearer ***`。
- 邮箱可保留首字符和域名，例如 `a***@example.com`。
- SSH 私钥、密码和 Webhook 密钥不输出任何内容。
- Git 命令参数中的 Token、密码和私钥口令应替换为 `<redacted>`。

```ts
function redact(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/(token|access_token|refresh_token)=([^&\s]+)/gi, '$1=<redacted>')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer <redacted>')
  }

  if (Array.isArray(value)) return value.map(redact)

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, val]) => [
        key,
        SENSITIVE_KEYS.includes(key.toLowerCase()) ? '<redacted>' : redact(val),
      ]),
    )
  }

  return value
}
```

### 9.4 前端安全

- Markdown 渲染必须经过 DOMPurify 或等价清洗。
- 代码中的链接、图片、`iframe`、`script` 和事件属性需要限制。
- 外部链接使用 `rel="noopener noreferrer"`，并由用户确认后打开。
- 不使用 `innerHTML` 直接渲染未清洗的 Gitee 内容。
- 对用户输入的仓库名、分支名、文件名和路径进行校验。
- 不把 Token 放入 URL 查询参数，除非接口要求且已确认风险。
- 错误页和日志不得显示完整请求头、Token、私钥或本地绝对路径。

### 9.5 Electron 安全

如果使用 Electron，应遵循最小权限原则：

```ts
const win = new BrowserWindow({
  webPreferences: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    preload: path.join(__dirname, 'preload.js'),
  },
})
```

要求：

- 关闭 `nodeIntegration`。
- 开启 `contextIsolation` 和 `sandbox`。
- 通过 `contextBridge` 暴露有限 API。
- IPC 通道使用白名单，不允许渲染进程传入任意命令。
- 对文件路径、仓库目录、Git 参数和下载路径做校验。
- 禁止加载未知远程页面；新窗口使用系统浏览器打开。
- 生产环境开启 CSP，并限制可加载资源。
- 自动更新包必须校验签名和版本来源。

### 9.6 Git 命令安全

禁止拼接 Shell 字符串：

```ts
// 错误示例
exec(`git clone ${repoUrl} ${localPath}`)

// 正确示例
spawn('git', ['clone', '--branch', branch, repoUrl, localPath], {
  cwd: workspaceRoot,
  shell: false,
})
```

Git 桥接层应实现：

- 可执行文件路径校验。
- 工作目录白名单或用户显式选择的目录。
- 参数数组传递。
- 命令超时、输出大小限制和进程取消。
- 环境变量中敏感信息隔离。
- 对 `--upload-pack`、`--receive-pack`、`-c` 等可执行参数进行风险控制。
- 不自动执行仓库钩子、安装脚本或未知程序。
- 对 `reset --hard`、`clean -fd`、强制推送等危险操作要求前端二次确认。

### 9.7 下载安全

- 校验目标路径，防止 `../` 路径穿越。
- 对文件名进行清理，移除空字节、路径分隔符和危险字符。
- 下载前检查磁盘空间。
- 对 MIME、扩展名、文件大小和重定向次数进行限制。
- 可选校验 SHA-256、文件签名或 Gitee 提供的校验信息。
- 对可执行文件、安装包和脚本文件增加风险提示。
- 下载完成后不要自动执行，除非用户明确选择。

---

## 10. Git 与本地工作区设计

### 10.1 GitBridge 接口

```ts
export interface GitBridge {
  checkGitVersion(): Promise<GitVersion>
  clone(options: CloneOptions): Promise<GitTaskHandle>
  openRepository(path: string): Promise<LocalRepoInfo>
  getStatus(path: string): Promise<LocalGitStatus>
  getBranches(path: string): Promise<GitBranch[]>
  getCommits(path: string, options?: CommitQuery): Promise<GitCommit[]>
  pull(path: string, options?: PullOptions): Promise<GitResult>
  push(path: string, options?: PushOptions): Promise<GitResult>
  commit(path: string, options: CommitOptions): Promise<GitResult>
  checkout(path: string, branch: string): Promise<GitResult>
  createBranch(path: string, branch: string): Promise<GitResult>
  stage(path: string, files: string[]): Promise<GitResult>
  unstage(path: string, files: string[]): Promise<GitResult>
  discard(path: string, files: string[]): Promise<GitResult>
  diff(path: string, options: DiffOptions): Promise<string>
}
```

### 10.2 命令执行器

```ts
export class GitProcessRunner {
  async run(
    args: string[],
    options: RunOptions,
  ): Promise<GitResult> {
    const child = spawn(this.gitPath, args, {
      cwd: options.cwd,
      env: this.buildEnv(options.env),
      shell: false,
    })

    let stdout = ''
    let stderr = ''
    const maxBytes = options.maxOutputBytes ?? 5 * 1024 * 1024

    child.stdout.on('data', (chunk) => {
      stdout = appendLimited(stdout, chunk, maxBytes)
      options.onOutput?.({ stream: 'stdout', text: chunk.toString() })
    })

    child.stderr.on('data', (chunk) => {
      stderr = appendLimited(stderr, chunk, maxBytes)
      options.onOutput?.({ stream: 'stderr', text: chunk.toString() })
    })

    return new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (code, signal) => {
        resolve({
          code: code ?? -1,
          signal,
          stdout: redact(stdout),
          stderr: redact(stderr),
          durationMs: Date.now() - options.startedAt,
        })
      })
    })
  }
}
```

### 10.3 克隆流程

1. 检查 Git 是否安装。
2. 检查目标目录是否存在、是否为空、是否可写。
3. 校验远端 URL 和分支名。
4. 构造 `git clone` 参数。
5. 启动进程并实时输出进度。
6. 用户取消时终止子进程并清理临时目录。
7. 成功后读取 remote、branch、HEAD 和工作区状态。
8. 保存 `LocalRepo` 关联信息。
9. 失败时保留脱敏日志和错误码。

### 10.4 工作区状态解析

建议使用 Git Porcelain 格式，而不是解析人类可读文本：

```bash
git status --porcelain=v1 -b -z
```

再根据状态码分类：

- `??`：未跟踪。
- `M`：修改。
- `A`：新增。
- `D`：删除。
- `R`：重命名。
- `C`：复制。
- `U`：冲突。

本地领先/落后信息可通过：

```bash
git rev-list --left-right --count @{upstream}...HEAD
```

或结合 `git status -sb` 解析。

### 10.5 提交与推送

提交前检查：

- 是否选择了文件。
- 提交信息是否为空。
- 当前分支是否处于 detached HEAD。
- 是否存在冲突文件。
- 仓库是否配置 `user.name` 和 `user.email`。
- 是否需要先拉取远端更新。

推送前检查：

- 远端和分支是否存在。
- 本地是否领先远端。
- 是否存在未提交修改或未解决冲突。
- 是否为强制推送；若是，必须二次确认。
- HTTPS 凭据或 SSH 密钥是否可用。

### 10.6 危险操作确认

以下操作必须弹出确认框：

- 丢弃工作区修改。
- 删除本地分支。
- 强制推送。
- 执行 `reset --hard`。
- 执行 `git clean`。
- 删除远端分支或标签。
- 合并、变基时可能覆盖本地修改。

确认框应展示：

- 仓库路径。
- 操作类型。
- 影响的分支或文件。
- 是否不可恢复。
- 建议先提交、暂存或备份。

---

## 11. 下载任务设计

### 11.1 下载器抽象

```ts
interface Downloader {
  createTask(request: DownloadRequest): Promise<DownloadTask>
  pause(taskId: string): Promise<void>
  resume(taskId: string): Promise<void>
  cancel(taskId: string): Promise<void>
  retry(taskId: string): Promise<void>
  onProgress(taskId: string, listener: (progress: DownloadProgress) => void): Unsubscribe
}
```

### 11.2 HTTP 下载流程

1. 请求 Release 资产或文件 URL。
2. 跟随重定向，但限制跳转次数和协议。
3. 读取 `Content-Length`、`Content-Range`、`Accept-Ranges`、`Content-Type`。
4. 若支持 `Range`，从已有分片大小继续。
5. 若不支持，重新下载到临时文件。
6. 定期持久化进度，避免应用崩溃后丢失。
7. 下载完成后校验文件大小和可选哈希。
8. 将临时文件移动到目标目录。
9. 触发完成事件并提供打开目录、分享或安装入口。

### 11.3 断点续传判断

```ts
function canResume(response: Response): boolean {
  return (
    response.headers.get('accept-ranges')?.toLowerCase() === 'bytes' ||
    response.status === 206
  )
}
```

请求头：

```http
Range: bytes=<start>-
```

若返回 `206 Partial Content`，应校验：

- `Content-Range` 的起始字节是否与本地分片一致。
- 总大小是否与原任务一致。
- 服务端是否返回了新的 `ETag` 或 `Last-Modified`。
- 临时文件是否完整且未被截断。

如果返回 `200`，说明服务端忽略 Range，应重新下载。

### 11.4 并发与存储

- 全局并发数建议默认 2～3，可由用户调整。
- 同一文件的多个任务应去重。
- 下载中写入 `.gitee-mate-download` 或 `.part` 临时文件。
- 应用重启后恢复未完成任务，但是否自动继续应让用户设置。
- 目标磁盘空间不足时暂停任务并提示。
- 文件名冲突时自动追加 `(1)`、`(2)`，或让用户选择覆盖。
- 下载完成后可按策略删除临时分片。

### 11.5 Android 适配

Android 端优先考虑：

- `DownloadManager`：适合系统级下载、通知和断点恢复。
- 前台服务 + OkHttp：适合需要自定义进度、鉴权头或分片的场景。
- WorkManager：适合网络恢复后重试。
- FileProvider：适合通过系统分享、安装器或文件管理器打开。

注意：

- 私有目录文件不能直接被其他应用访问，需要 FileProvider 授权。
- Android 10+ 的分区存储限制可能影响公共下载目录。
- 后台任务受系统电量、网络和厂商策略影响，不能承诺始终不中断。
- 若 URL 带临时签名，过期后需要重新获取。

---

## 12. 状态管理与页面架构

### 12.1 Pinia 状态划分

建议拆分为：

```text
stores/
├── account.ts        # 账号、当前账号、授权状态
├── repo.ts           # 仓库列表、筛选、分页、详情
├── code.ts           # 分支、标签、提交、文件树
├── issue.ts          # Issue 列表、详情、评论
├── pullRequest.ts    # PR 列表、详情、评论、合并
├── release.ts        # Release 和资产
├── download.ts       # 下载任务
├── localGit.ts      # 本地仓库和 Git 状态
├── notification.ts   # 通知和未读数
├── settings.ts       # 主题、语言、缓存和安全设置
└── ui.ts             # 弹窗、Toast、加载状态、侧边栏
```

### 12.2 列表状态机

```ts
type ListState<T> =
  | { status: 'idle' }
  | { status: 'loading'; page: number }
  | { status: 'refreshing'; data: T[] }
  | { status: 'success'; data: T[]; hasMore: boolean }
  | { status: 'empty' }
  | { status: 'error'; error: GiteeApiError; data?: T[] }
```

列表组件应支持：

- 首次加载骨架屏。
- 下拉刷新。
- 上拉加载更多。
- 后台静默刷新。
- 错误重试。
- 缓存数据回显。
- 请求取消和竞态保护。

### 12.3 数据获取模式

建议使用“缓存优先 + 后台刷新”：

```ts
async function loadRepoList(query: RepoQuery) {
  const cached = await cache.getRepoList(currentAccountId, query)

  if (cached) {
    store.setRepoList(cached)
    refreshInBackground(query)
    return
  }

  store.setLoading()
  const data = await api.fetchRepoList(query)
  await cache.setRepoList(currentAccountId, query, data)
  store.setRepoList(data)
}
```

对于强实时操作，例如评论、合并和删除，应在写成功后主动刷新相关数据，而不是等待缓存过期。

### 12.4 路由设计

```text
/
/repos
/repos/:owner/:repo
/repos/:owner/:repo/code
/repos/:owner/:repo/commits
/repos/:owner/:repo/issues
/repos/:owner/:repo/pulls
/repos/:owner/:repo/releases
/repos/:owner/:repo/settings
/issues
/pulls
/releases
/notifications
/local-repos
/accounts
/settings
```

路由守卫负责：

- 未添加账号时跳转引导页。
- 账号 Token 失效时提示重新授权。
- 无权限访问私有仓库时展示错误页。
- 应用锁开启时先进入锁定页。

---

## 13. 通知与轮询

### 13.1 第一期方案

第一期可采用应用内轮询：

- 桌面端应用可见时每 60～120 秒刷新未读通知。
- 移动端进入前台或手动刷新时拉取。
- 后台轮询频率必须降低，并遵守系统限制。
- 网络异常、限流或 Token 失效时停止轮询并退避。

### 13.2 后续方案

如果需要实时通知，可评估：

- Gitee Webhook 接收服务。
- 自建推送服务。
- 移动厂商推送通道。
- WebSocket 或 SSE，但需确认 Gitee 是否提供稳定能力。

没有服务端时，不应声称支持真正的实时推送。

### 13.3 通知跳转

通知对象至少包含：

```ts
interface NotificationItem {
  id: string
  accountId: string
  type: 'issue' | 'pull_request' | 'comment' | 'mention' | 'release' | 'other'
  title: string
  repoFullName?: string
  number?: number
  unread: boolean
  createdAt: string
  htmlUrl?: string
}
```

点击通知后：

1. 切换到对应账号。
2. 检查账号是否有效。
3. 跳转仓库、Issue、PR 或 Release。
4. 若权限不足，展示原因和网页入口。
5. 成功查看后标记已读。

---

## 14. 国际化与主题

### 14.1 国际化

- 使用 `vue-i18n` 或等价方案。
- 第一期提供简体中文和英文。
- 所有页面标题、按钮、状态、错误提示、确认文案和帮助文档均走语言包。
- 日期、数字、文件大小和相对时间使用 `Intl` API。
- 不把中文硬编码到组件模板中，便于后续扩展。

示例：

```ts
const messages = {
  'zh-CN': {
    repo: {
      clone: '克隆仓库',
      openInBrowser: '在 Gitee 中打开',
    },
  },
  en-US: {
    repo: {
      clone: 'Clone repository',
      openInBrowser: 'Open in Gitee',
    },
  },
}
```

### 14.2 主题

主题变量分为：

- 品牌色、成功色、警告色、危险色。
- 页面背景、卡片背景、边框、文本主色/次色/禁用色。
- 代码编辑器背景、语法高亮颜色、diff 新增/删除背景。
- 移动端安全区域和桌面端窗口尺寸。

支持：

- 浅色。
- 深色。
- 跟随系统。

代码高亮主题应同时提供浅色和深色版本，并确保对比度满足可读性要求。

---

## 15. 性能设计

### 15.1 列表性能

- 超过 100 条数据使用分页或虚拟滚动。
- 仓库卡片、Issue 卡片和 PR 卡片避免重复计算。
- 搜索输入使用 200～300ms 防抖。
- 滚动事件使用 `passive: true`，避免阻塞主线程。
- 图片使用懒加载和缩略图。
- 长文本默认折叠，点击后展开。

### 15.2 大文件与 diff

- 文件内容超过预览阈值时只加载前 N 行，并提供“加载更多”或下载。
- 大 diff 使用虚拟滚动，不一次性渲染所有行。
- 对提交文件数量、patch 大小和单文件大小设置上限。
- 解析大 patch 时使用 Web Worker 或分批处理。
- 图片、视频、PDF 等使用原生预览或系统应用打开，不全部转成文本。

### 15.3 请求性能

- 按账号和接口设置并发队列。
- 相同请求进行合并，避免多个组件同时发起重复请求。
- 对仓库详情中的多个独立资源使用 `Promise.all`，但要限制并发。
- 写操作使用按钮 loading、禁用和幂等键，防止重复提交。
- 缓存命中时先渲染本地数据，再后台更新。

### 15.4 内存与资源释放

- 取消未完成的请求、下载、Git 进程和定时器。
- 离开页面时释放图表、代码高亮、图片和大文本引用。
- 日志和下载分片设置大小上限。
- 桌面端关闭窗口或退出应用时终止子进程。
- Android 页面销毁时取消网络请求和监听。

---

## 16. 错误处理与可观测性

### 16.1 前端错误边界

Vue 应用应设置全局错误处理：

```ts
app.config.errorHandler = (error, instance, info) => {
  logger.error('vue-error', {
    error: redact(error),
    info,
    component: instance?.$options?.__name,
  })
}
```

页面级错误边界负责：

- 展示可恢复的错误状态。
- 提供重试、返回和查看日志入口。
- 不把堆栈、Token、路径或请求头直接展示给用户。

### 16.2 日志结构

```ts
interface LogEntry {
  id: string
  timestamp: string
  level: 'debug' | 'info' | 'warn' | 'error'
  module: string
  accountId?: string
  action: string
  result: 'success' | 'failed' | 'canceled'
  durationMs?: number
  errorCode?: string
  message: string
  context?: Record<string, unknown>
}
```

日志文件应按大小和时间轮转。默认只在本地保存；用户导出时执行脱敏。

### 16.3 诊断报告

诊断报告可包含：

- 应用版本、构建号、平台、系统版本、架构。
- 网络状态、Git 版本、下载器状态。
- 当前账号数量、账号状态，不包含 Token。
- 最近错误码、请求耗时、重试次数和下载任务状态。
- 数据库版本、缓存大小和日志摘要。

不应默认包含：

- Token、私钥、密码、Webhook 密钥。
- 完整仓库路径、邮箱和私有文件内容，除非用户明确选择包含。
- 完整请求体和响应体。

### 16.4 崩溃收集

如接入第三方崩溃收集服务，应满足：

- 用户可关闭。
- 首次启动明确告知采集内容和隐私政策。
- 自动脱敏请求头、URL 中的敏感参数、本地路径和用户内容。
- 不采集仓库文件内容、提交内容或 SSH 私钥。
- 提供数据删除和退出统计入口。

---

## 17. 测试策略

### 17.1 测试分层

| 层级 | 目标 | 工具建议 |
|---|---|---|
| 单元测试 | 工具函数、分页、缓存、脱敏、状态机、Git 参数构造 | Vitest |
| 组件测试 | 列表、表单、弹窗、权限按钮、空状态和错误状态 | Vue Test Utils |
| 集成测试 | API 适配、数据库、下载器、GitBridge、IPC | Vitest + Mock/MSW |
| E2E 测试 | 登录、仓库浏览、Issue 评论、PR 合并、下载和克隆 | Playwright |
| 平台测试 | Windows 安装、Android 权限、后台下载、系统分享 | 真机/模拟器/CI |
| 安全测试 | 依赖漏洞、密钥扫描、路径穿越、XSS、IPC 滥用 | npm audit、依赖扫描、静态扫描 |

### 17.2 API 测试

需要使用测试账号和测试仓库验证：

- Token 有效、失效、权限不足、限流和网络错误。
- 分页、排序、筛选和搜索。
- 仓库、分支、提交、文件、Issue、PR、Release 的真实字段。
- 创建、更新、评论、关闭、合并、删除等写操作。
- 接口字段缺失、类型变化、空数组和分页边界。
- 写操作重复提交和并发冲突。

建议提供 Mock Server 和录制的脱敏响应，避免测试依赖真实 Token 和网络。

### 17.3 Git 测试

桌面端应覆盖：

- Git 未安装、版本过低和路径错误。
- 克隆成功、目录非空、网络中断和认证失败。
- 工作区脏、冲突、 detached HEAD、未配置用户信息。
- 拉取、推送、提交、暂存、丢弃、分支切换和强制推送确认。
- 命令超时、输出过大、进程取消和子进程退出。
- SSH 主机指纹、私钥口令错误、代理和凭据助手。

### 17.4 下载测试

- 小文件、大文件、空文件和不存在的资产。
- 支持 Range、不支持 Range、重定向、签名过期和 404。
- 暂停、恢复、取消、重试、磁盘满和文件名冲突。
- 应用重启后任务恢复。
- Android 后台限制、存储权限和系统分享。

### 17.5 验收测试用例

| 编号 | 用例 | 预期结果 |
|---|---|---|
| TC-ACC-01 | 添加有效 Token | 账号信息、权限和仓库列表正常加载 |
| TC-ACC-02 | 添加无效 Token | 提示认证失败，不保存为可用账号 |
| TC-ACC-03 | 切换账号 | 所有列表、缓存和通知按新账号隔离 |
| TC-ACC-04 | 删除账号 | Token、缓存、索引和关联数据被清理 |
| TC-REP-01 | 加载私有仓库 | 仅显示当前账号有权限的仓库 |
| TC-REP-02 | 仓库分页 | 翻页不重复、不丢页、不串账号 |
| TC-FILE-01 | 预览大文件 | 不卡死，支持加载更多或下载 |
| TC-ISS-01 | 评论 Issue | 评论成功并刷新详情，重复点击不会重复提交 |
| TC-PR-01 | 合并冲突 PR | 阻止合并并展示冲突原因 |
| TC-REL-01 | 下载中断后恢复 | 支持 Range 时续传，否则重新下载 |
| TC-GIT-01 | 克隆私有仓库 | 认证成功后可拉取和推送 |
| TC-GIT-02 | 脏工作区切换分支 | 提示风险并阻止或要求确认 |
| TC-SEC-01 | 导出日志 | 不包含明文 Token、密码和私钥 |
| TC-UI-01 | 深色模式 | 代码、diff、弹窗和表单均可读 |
| TC-AND-01 | 后台下载 | 按系统能力继续、暂停或在恢复后重试 |

---

## 18. 构建、发布与版本管理

### 18.1 版本号

采用语义化版本：

```text
MAJOR.MINOR.PATCH
```

示例：

- `0.1.0`：首个内部验证版本。
- `0.2.0`：新增 Issue/PR/Release 能力。
- `0.3.0`：新增桌面 Git 能力。
- `1.0.0`：正式发布。

构建号可使用：

```text
0.1.0+20261224.1
```

### 18.2 环境配置

区分：

- `development`：本地调试、Mock、详细日志。
- `staging`：测试账号和测试仓库。
- `production`：关闭调试入口、限制日志、启用更新和崩溃收集。

环境变量不得直接放入前端可公开访问的包中保存秘密。Client Secret、Webhook 密钥和签名私钥应放在 CI Secret 或服务端。

### 18.3 桌面端发布

Electron 发布建议：

- Windows：NSIS 安装包、便携版可选。
- macOS：DMG、ZIP；如分发需代码签名和公证。
- Linux：AppImage、DEB 或 RPM，按用户需求选择。
- 自动更新：使用 `electron-updater` 或等价方案，更新包必须校验签名。
- 代码签名：Windows 证书、macOS 开发者证书和公证流程需提前准备。

Tauri 发布时需分别准备 Rust 工具链、签名证书、安装包格式和自动更新密钥。

### 18.4 Android 发布

- 第一期可提供 APK 用于内部测试。
- 正式分发可使用 AAB，并按应用商店要求配置签名、隐私政策、数据安全表单和权限说明。
- 检查 `INTERNET`、`ACCESS_NETWORK_STATE`、通知、文件访问、生物识别等权限是否最小化。
- 不申请与功能无关的通讯录、定位、短信等敏感权限。
- 适配 Android 版本、设备尺寸、深色模式和系统返回手势。

### 18.5 CI/CD

建议流水线：

```text
安装依赖 -> Lint -> 类型检查 -> 单元测试 -> 构建 -> 集成测试 -> 安全扫描 -> 打包 -> 签名 -> 发布
```

GitHub Actions、GitLab CI、Gitee Go 或其他 CI 均可。构建产物应保存：

- 版本号和 Git Commit。
- 构建时间、平台和架构。
- 产物哈希。
- 签名信息。
- 依赖扫描结果。

### 18.6 发布检查清单

- [ ] 所有接口能力已通过真实测试账号验证。
- [ ] 权限不足、限流、断网、超时和 404 有明确提示。
- [ ] Token、SSH 私钥、日志和导出文件无明文泄露。
- [ ] 高危操作均有二次确认。
- [ ] 下载、克隆、推送和合并任务可取消、可重试。
- [ ] 数据库迁移和旧版本升级测试通过。
- [ ] Windows、Android 真机或模拟器验证通过。
- [ ] 应用图标、名称、版权、许可证和隐私政策齐全。
- [ ] 自动更新、代码签名和回滚方案验证通过。
- [ ] 发布说明、已知问题和回滚方式已准备。

---

## 19. 接口验证清单

开发前应使用测试账号和测试仓库完成以下验证。未验证前，相关功能应标记为“实验性”或“需确认”。

### 19.1 账号与仓库

- 获取当前用户。
- 获取用户仓库、组织仓库和公开仓库。
- 仓库创建、更新、删除、归档、Fork 和可见性变化。
- 分页、排序、搜索、组织筛选和权限字段。
- Token scope、OAuth 回调、Token 刷新和撤销。

### 19.2 代码与提交

- 分支列表、创建、删除和保护状态。
- 标签列表、创建和删除。
- 提交列表、详情、文件变更和 diff。
- 目录树、文件内容、二进制文件和大文件。
- 文件创建、更新、删除，以及 SHA 冲突处理。
- 单文件历史和提交搜索。

### 19.3 Issue 与 PR

- Issue 列表、详情、创建、更新、评论、关闭、重开和标签。
- PR 列表、详情、创建、评论、合并、关闭和重新打开。
- 跨 Fork PR、源/目标仓库、分支和合并方式。
- 行内评论、Review、审查请求、Check 状态和合并冲突。
- 关联 Issue、里程碑、负责人和参与者。

### 19.4 Release 与下载

- Release 列表、详情、创建、更新、删除。
- 附件上传、下载、重定向、签名 URL 和过期时间。
- `Range`、`206`、`Content-Range` 和断点续传。
- 大文件上传限制、分片能力和取消机制。

### 19.5 协作设置

- SSH Key 列表、创建和删除。
- 协作者列表、添加、权限修改和移除。
- 分支保护规则的字段、权限和更新方式。
- Webhook 创建、更新、删除、测试、事件和密钥校验。
- 通知列表、已读、订阅和事件类型。

### 19.6 高级能力

- Gitee Go 工作流、运行、任务、日志、产物、变量、密钥、手动触发和取消。
- Fork 同步、上游比较、合并上游和冲突处理。
- 代码搜索、高级查询语法和搜索结果权限。
- 企业版、组织版、企业空间和审计日志差异。
- Webhook 投递记录、失败重试和签名验证。

---

## 20. 风险与技术决策

| 风险 | 影响 | 应对方案 |
|---|---|---|
| Gitee API 字段或权限与预期不一致 | 页面状态、按钮和写操作失败 | 建立 DTO、能力注册表和真实接口验证清单；未验证功能降级 |
| OAuth 或 Token 权限范围不足 | 无法创建 Issue、PR、文件或管理设置 | 明确 scope 申请、授权引导和权限不足提示 |
| 跨 Fork PR 和上游同步受限 | 无法完整实现同步流程 | 提供网页跳转、本地 Git 或手动操作指引 |
| Release 下载不支持 Range | 无法断点续传 | 下载器自动降级为整文件重下，任务状态仍可记录 |
| 桌面端 Git 环境复杂 | 克隆、推送和 SSH 认证失败 | 内置环境检测、诊断报告、Git 路径配置和错误修复指引 |
| Android 后台限制 | 下载任务可能中断 | 使用系统下载器、前台服务或 WorkManager，并允许手动重试 |
| 本地敏感数据泄露 | Token、私钥或日志被读取 | 系统安全存储、加密、脱敏、应用锁和数据清理 |
| 前端渲染大 diff 卡顿 | 页面无响应或内存溢出 | 分页、虚拟列表、Web Worker、限制 patch 大小和懒加载 |
| 多账号缓存串号 | 展示错误仓库或私有数据 | 所有缓存、请求、日志、下载和 Git 关联强制带 `accountId` |
| 自动更新或代码签名失败 | 用户无法升级或安装包被拦截 | 提前准备证书、签名、校验、灰度和回滚机制 |
| Gitee 服务端限流 | 列表和详情加载失败 | 并发队列、退避重试、缓存和用户手动刷新 |
| 开源许可证冲突 | 发布或商用合规风险 | 建立依赖许可证清单，优先使用宽松许可证 |

---

## 21. 推荐里程碑

### M0：技术验证

目标：确认 Gitee API 和三端基础能力。

交付：

- 接口验证脚本和验证报告。
- 账号认证、仓库列表、仓库详情 Demo。
- Electron/Android 壳和 IPC/Bridge 最小示例。
- 加密存储、日志脱敏和错误处理基础模块。

### M1：只读仓库版

目标：完成多账号、仓库、代码、提交和文件浏览。

交付：

- 账号管理和全局切换。
- 仓库搜索、筛选、分页和缓存。
- 分支、标签、提交、文件预览。
- Web、Windows 和 Android 基础界面。
- 单元测试、构建和内部安装包。

### M2：协作处理版

目标：完成 Issue、PR、Release 和下载。

交付：

- Issue 评论、创建、关闭和筛选。
- PR 详情、评论、合并状态和基础合并。
- Release 资产下载、断点续传和任务管理。
- 通知列表和跳转。
- 应用锁、数据清理和诊断导出。

### M3：桌面 Git 版

目标：完成本地仓库和 Git 联动。

交付：

- Git 检测、克隆、关联目录和状态展示。
- 拉取、推送、提交、暂存、分支切换和 diff。
- SSH 配置、连接测试、命令日志和危险操作确认。
- 本地仓库备份、恢复和错误诊断。

### M4：管理增强版

目标：补充设置、搜索、备份和自动化。

交付：

- SSH Key、协作者、分支保护和 Webhook 管理。
- 全局搜索、收藏、待办和看板。
- 加密备份、恢复、迁移和自动更新。
- Gitee Go、CI 状态或其他高级能力，仅在接口验证通过后接入。

### M5：正式发布

目标：完成安全、兼容性、发布和运营准备。

交付：

- 三端正式构建和签名。
- 自动化测试、安全扫描和性能报告。
- 隐私政策、用户协议、开源许可和帮助文档。
- 应用商店或下载页发布材料。
- 灰度发布、崩溃监控、版本回滚和用户反馈机制。

---

## 22. 后续可扩展架构

### 22.1 云端同步

如未来引入后端，建议采用“本地优先 + 可选同步”：

- 本地数据仍为权威数据源。
- 同步内容仅包括账号备注、分组、收藏、UI 设置和本地仓库关联。
- Token 如需同步，必须使用端到端加密或明确的服务端密钥管理方案。
- 同步冲突采用时间戳、版本号和字段级合并策略。
- 用户可关闭同步并删除云端数据。

### 22.2 插件化

可将以下能力设计为插件或适配器：

- Gitee API 版本适配。
- Gitee Go、CI、Webhook 等可选模块。
- 第三方代码搜索、通知、翻译和 Markdown 渲染。
- 不同 Git 客户端或 SSH 实现。

插件接口应限制权限、网络访问、文件系统和 IPC 能力，并对第三方插件进行签名和审核。

### 22.3 多平台原生迁移

当移动端复杂度提升时，可逐步将高频页面迁移到原生：

- Android：Jetpack Compose + Room + OkHttp。
- iOS：SwiftUI + Core Data 或 SQLite。
- 共享业务逻辑可使用 Kotlin Multiplatform 或 TypeScript 包。

迁移时应保留 `domain`、`api`、`storage` 和 `downloader` 的接口抽象，避免 UI 与平台强耦合。

---

## 23. 开发规范

### 23.1 Git 分支策略

建议采用轻量 Git Flow 或 trunk-based：

- `main`：稳定发布分支。
- `develop`：日常集成分支。
- `feature/*`：功能分支。
- `fix/*`：缺陷修复分支。
- `release/*`：发布准备分支。

提交信息建议使用 Conventional Commits：

```text
feat(account): support token validation
fix(repo): preserve pagination after filter change
test(download): add range resume case
docs(prd): update release scope
```

### 23.2 Code Review

合并前至少检查：

- 是否存在明文 Token、私钥、密码或日志泄露。
- 是否绕过权限校验和高危确认。
- 是否使用 Shell 字符串拼接执行 Git。
- 是否处理分页、取消、重试、缓存失效和并发。
- 是否补充单元测试或集成测试。
- 是否更新接口验证清单和文档。
- 是否引入不兼容许可证或高危依赖。

### 23.3 文档维护

以下内容应随代码同步更新：

- `README.md`：运行、构建、测试和发布说明。
- `docs/api-verification.md`：Gitee 接口真实验证结果。
- `docs/security.md`：安全策略、威胁模型和数据删除说明。
- `docs/release-checklist.md`：发布检查项。
- `CHANGELOG.md`：版本变更和已知问题。

---

## 24. 总结

GiteeMate 的技术核心不是简单封装 Gitee 网页，而是构建一个“多账号隔离、接口可验证、本地能力受控、敏感数据可保护、三端体验一致”的开发者工具。

首期建议优先打通：

1. 多账号认证与安全存储。
2. 仓库、代码、Issue、PR、Release 的只读和基础写操作。
3. 缓存、分页、错误、日志和权限体系。
4. 桌面端 Git 与下载任务。
5. Android 下载、分享和应用锁。

对于 Gitee Go、跨 Fork 同步、高级 Review、Webhook 投递、代码搜索和企业版能力，应先通过真实接口验证，再决定是否纳入正式版本。任何未验证能力都应通过能力注册表、降级页面或网页跳转承接，避免把接口文档中的理论字段直接当成稳定产品承诺。

> （注：部分内容由豆包 AI 生成）