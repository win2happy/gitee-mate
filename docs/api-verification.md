# GiteeMate 接口验证清单与结果

> 验证依据：Gitee OpenAPI v5 官方 swagger 描述（`https://gitee.com/api/v5/swagger_doc`，2026-12-24 抓取并解析，共 266 个操作），结合 `https://gitee.com/api/v5/swagger` 页面与公开 OAuth 文档。
> 说明：本清单记录的是**接口契约层面**的核对结果与降级方案；真实账号下的写操作与权限差异仍需在发布前使用测试账号/测试仓库回归（见文末待验证项）。

## 1. 认证方式

| 项目 | 结果 | 处理 |
|---|---|---|
| 官方 swagger 认证参数 | 全部端点使用 `access_token` 查询/表单参数 | 请求默认发送 `Authorization: token <token>` 请求头（Gitee 社区反馈支持该形式）；若返回 401，则自动回退为官方 `access_token` 参数并记住该账号的回退状态，后续请求直接使用参数方式 |
| 令牌在日志中的暴露 | — | 网络日志只记录 method/path/status/耗时/重试次数；path 中若含 `access_token` 会替换为 `<redacted>`；日志、备份、诊断包均经脱敏模块处理 |
| OAuth 授权码模式 | 支持：`https://gitee.com/oauth/authorize`，换取 `https://gitee.com/oauth/token`（`grant_type=authorization_code`） | OAuth 回调地址需为应用自身地址（`location.origin + pathname`），回调 `?code=` 在启动时转换为 `#/oauth/callback`；OAuth 令牌可能过期，长期使用建议私人令牌 |
| 限流与错误体 | 响应包含 `X-RateLimit-Limit`/`X-RateLimit-Remaining`，错误体为 `{message}` 或 `{error}` | 401→AUTH_INVALID；403 区分限流/权限范围/无权限；404/409/422/429/5xx 分别映射；GET 自动指数退避重试（最多 2 次，429 遵循 `Retry-After`，>12s 不重试），写操作不自动重试 |

## 2. 已核对并实现的端点

| 模块 | 端点 | 说明 |
|---|---|---|
| 用户 | `GET /user`、`GET /user/orgs`、`GET /user/issues` | 账号校验、组织列表、工作台待办聚合 |
| 仓库 | `GET /user/repos`（visibility/affiliation/type/sort/direction/q/page/per_page）、`GET /orgs/{org}/repos`、`GET /repos/{owner}/{repo}`、`PATCH /repos/{owner}/{repo}`、`GET /repos/{owner}/{repo}/readme`、`GET /languages`、`GET /compare/{base}...{head}` | 排序仅 created/updated/pushed/full_name 由服务端支持；Star/Fork 排序在已加载数据上客户端排序；Fork 对比使用 compare 尽力而为，失败降级为网页提示 |
| 订阅 | `GET/PUT/DELETE /user/subscriptions/{owner}/{repo}` | PUT 需 `watch_type`（watching/ignoring） |
| 分支 | `GET /branches`、`GET /branches/{branch}`、`POST /branches`（`refs` 基础分支 + `branch_name` 新分支名）、`PUT/DELETE /branches/{branch}/protection`、`PUT /branches/setting/new`、`PUT/DELETE /branches/{wildcard}/setting` | 规则参数：`wildcard`、`pusher`、`merger`、`mode`(standard/review)、`escapse_protect_branch_list`；接口无规则列表查询，页面仅展示 `branches[].protected` 并支持按通配符创建/更新/删除规则 |
| 标签 | `GET /tags`、`POST /tags`（`refs`、`tag_name`、`tag_message`） | **无 DELETE 标签端点** |
| 提交 | `GET /commits`（sha/path/author/since/until/page/per_page）、`GET /commits/{sha}` | 返回模型可能为 GitHub 风格嵌套或扁平结构，映射层兼容两种形态 |
| 文件 | `GET /contents/{path}`、`GET /raw/{path}`、`GET /zipball`（`ref`、`expected_path`）、`POST/PUT/DELETE /contents/{path}`、`GET /git/trees/{sha}`（`recursive=1`） | 更新/删除必须提供最新 `sha`；内容以 Base64（UTF-8）编码；`zipball` 支持 `expected_path` 实现目录归档；`git/trees` 用于仓库内文件名检索（返回 `tree[]`：path/type/sha） |
| Issue | `GET/POST /repos/{owner}/{repo}/issues`（列表）、**`POST /repos/{owner}/issues`（创建，`repo` 在表单参数中）**、**`PATCH /repos/{owner}/issues/{number}`（更新）**、`GET/POST /issues/{number}/comments`、`PATCH/DELETE /issues/comments/{id}`、`GET/POST /labels`、`PATCH/DELETE /labels/{name}`、`GET/POST/PATCH/DELETE /milestones` | Issue 标识 `number` 为字符串（如 `I9ABC123`）；状态值 open/progressing/closed/rejected/all；创建/更新 `labels` 为逗号分隔字符串、`assignee` 为单个用户名、`milestone` 为数字；里程碑创建/更新要求 `due_on`；**无附件上传、无 Issue 订阅端点** |
| Pull Request | `GET/POST /pulls`、`GET/PATCH /pulls/{number}`、`PUT /pulls/{number}/merge`（`merge_method`=merge/squash/rebase，`prune_source_branch`，`close_related_issue`）、`GET /pulls/{number}/merge`、`GET /pulls/{number}/commits`、`GET /pulls/{number}/files`、`GET/POST /pulls/{number}/comments`（`commit_id`/`path`/`position`）、`PATCH/DELETE /pulls/comments/{id}`、`PUT /pulls/comments/{id}/resolve|unresolve`、`GET /pulls/{number}/issues`、`GET /pulls/{number}/operate_logs`、`POST /pulls/{number}/review`、`POST /pulls/{number}/test`、`GET /commits/{ref}/check-runs` | 审查/测试状态取自 `assignees[]/testers[]` 的 `accept` 字段；行内评论若被服务端拒绝（400/422/404）自动降级为普通评论并标注文件位置；合并错误按冲突/权限/保护/检查原因提示 |
| Release | `GET/POST /releases`、`GET/PATCH/DELETE /releases/{id}`、`GET /releases/tags/{tag}`、`GET /releases/{release_id}/attach_files`、`POST /attach_files`（multipart `file`）、`DELETE /attach_files/{id}`、`GET /attach_files/{id}/download` | 模型无 `draft` 字段；附件下载使用 API 下载端点（不依赖网页登录态），下载次数接口未返回时显示「暂无数据」 |
| SSH Key | `GET/POST /user/keys`、`DELETE /user/keys/{id}` | 指纹在本地由公钥 blob 计算 SHA256 |
| 协作者 | `GET /collaborators`、`PUT/DELETE /collaborators/{username}`、`GET /collaborators/{username}/permission` | permission 枚举 pull/push/admin |
| Webhook | `GET/POST /hooks`、`GET/PATCH/DELETE /hooks/{id}`、`POST /hooks/{id}/tests` | 字段：`url`、`title`、`encryption_type`(0 密码 / 1 签名密钥)、`password`、push/tag_push/issues/note/merge_requests 事件；密钥不进入模型、列表、缓存或日志 |
| 通知 | `GET /notifications/count`、`GET /notifications/threads`、`PATCH /notifications/threads/{id}`、`PUT /notifications/threads` | 返回 `{total_count, list}`；仅支持 `unread`/`type`/`since`/`before` 等参数，类型归一化在客户端完成；无实时推送 |
| 搜索 | `GET /search/repositories`（q/owner/fork/language/sort/order/page/per_page）、`GET /search/issues`（q/repo/language/label/state/author/assignee/sort/order）、`GET /search/users` | **无代码搜索端点**；无提交搜索端点，提交搜索改为在指定仓库提交列表上筛选（最多 3 页 × 50 条） |
| 组织 | `GET /user/orgs` | 仓库筛选中的组织维度 |

## 3. 明确不支持/降级的能力

| 能力 | 原因 | 降级方式 |
|---|---|---|
| 删除远程分支 | swagger 无对应 DELETE 端点 | 二次提示后跳转 `https://gitee.com/{owner}/{repo}/branches` |
| 删除标签 | swagger 无 DELETE `/tags/{tag}` | 提示后跳转仓库 tags 页面；删除 Release 时单独提示标签不随 Release 删除 |
| 代码搜索 | 无 search code 端点 | 跳转 `search.gitee.com` 代码搜索 |
| 提交搜索 API | 无提交搜索端点 | 选定仓库提交列表筛选，界面注明范围 |
| Issue 附件上传 | 无端点 | 提示使用图片/附件链接，支持在评论中插入 Markdown 图片链接 |
| Issue 关注/订阅 | 无端点 | 提示前往网页或使用通知轮询 |
| Release 草稿 | Release 模型无 draft | 仅支持预发布标记，界面注明 |
| PR 跨 Fork 同步 | 无直接接口 | 提示使用网页或本地 Git（合并/变基后推送） |
| 通知实时推送 | 无 WebSocket/推送端点 | 前台轮询（默认 120 秒，可配置），界面不宣称实时 |
| 分支保护规则列表 | 无查询端点 | 展示分支 `protected` 标记，规则管理按通配符操作并在界面说明 |
| Gitee Go 流水线 | 属于后续迭代范围 | 不做假入口，后续版本按接口验证后接入 |

## 4. 发布前需使用真实账号回归的项目

1. 真实令牌下 `Authorization: token` 头与 401 自动回退 `access_token` 的行为。
2. 创建 Issue（`POST /repos/{owner}/issues`，表单中的 `repo`）与更新 Issue 的字段兼容性（`labels` 逗号分隔、`assignee`、`milestone`）。
3. 分支创建（`refs` + `branch_name`）、标签创建、保护规则创建的参数语义。
4. 文件创建/更新/删除的 Base64 编码、`author`/`committer` 嵌套字段、409 冲突返回。
5. PR 行内评论 `path/position/commit_id` 的实际接受情况与降级路径。
6. `POST /pulls/{number}/review`、`/test`、`/assignees` 参数（swagger 中 owner/repo 被标注为 integer，实际按路径字符串发送）与返回。
7. Release 附件上传大小限制、附件下载端点鉴权方式与重定向。
8. Webhook `encryption_type` 与 `password` 语义、测试接口返回。
9. 通知接口类型字段（`type`/`subject.type`）实际取值与跳转 URL 结构（Issue 标识解析）。
10. `search/repositories`、`search/issues` 的排序/分页与权限范围（私有仓库是否可见）。
11. OAuth 授权码流程在 Web 与桌面端的回调地址与 CORS 行为（桌面端 OAuth 页面会提示使用令牌）。
12. 企业版/组织版/企业空间的字段差异与权限。
