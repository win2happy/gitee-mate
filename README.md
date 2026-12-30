# GiteeMate

> Gitee 多账号仓库、代码与协作管理工具（非 Gitee 官方产品，与 Gitee 无隶属、背书或担保关系）

GiteeMate 是一个本地优先的开发者工具：在一个应用里管理多个 Gitee 账号，浏览仓库、分支、提交、Issue、Pull Request、Release，并在桌面端与本地 Git 工作区联动。实现依据 `docs/GiteeMate-产品需求文档.md` 与 `docs/GiteeMate-技术开发文档.md`，接口口径按 Gitee OpenAPI v5（`https://gitee.com/api/v5`）真实 swagger 核对（见 `docs/api-verification.md`）。

## 组成

| 目录 | 说明 |
|---|---|
| `src/` | 共享的 Vue 3 + TypeScript 前端（Web / Electron 渲染进程 / Android WebView 共用） |
| `electron/` | Electron 主进程与 preload：安全存储、受控文件桥接、Git/SSH 执行、断点续传下载器、OAuth 换取令牌 |
| `android/` | Android WebView 壳（Kotlin）：安全存储、分享、安全检测、FLAG_SECURE；Web 前端通过 `npm run android:sync` 同步进 `assets/www` |
| `tests/` | Vitest 单元测试（脱敏、加密、缓存、备份恢复、Git 输出解析等） |
| `scripts/` | 开发与构建辅助脚本 |
| `docs/` | 产品需求文档、技术开发文档、接口验证清单、安全说明、发布检查清单 |
| `tmp/` | **运行期与构建期产生的所有临时文件统一存放目录（已加入 `.gitignore`）** |

## 快速开始

环境要求：Node.js **22.12 及以上**（Electron 45 与 electron-builder 26 的构建依赖要求）、JDK 17（仅 Android 构建需要）、Gradle 8.7+。

```bash
npm install                 # 若 Electron 二进制未自动下载：ELECTRON_CACHE=$PWD/tmp/electron-cache node node_modules/electron/install.js
npm run dev                 # Web 端开发（Vite，默认 http://localhost:5173）
npm run test                # 单元测试
npm run build               # 类型检查 + Web 生产构建（输出 dist/）
npm run desktop:dev         # 桌面端开发（Vite + Electron）
npm run desktop:build       # 构建 Windows x64 NSIS 安装包（输出 release/）
npm run android:sync        # 将 dist/ 同步到 Android 壳（需先 npm run build）
npm run version:sync        # 将 version.json 的版本号同步到 package.json / package-lock.json
```

## 版本号唯一来源

应用版本号只维护根目录 `version.json` 的 `version` 字段（semver，如 `0.1.0`）。升级版本时只修改这一处：

- Web / 前端：`vite.config.ts` 读取 `version.json` 注入 `__APP_VERSION__`，用于设置页/帮助页/诊断包/User-Agent。
- Electron 主进程：运行时读取打包进来的 `version.json`（`package.json` 的 `version` 仅作兜底）。
- Android：`android/app/build.gradle` 直接读取仓库根目录 `version.json` 作为 `versionName`，`versionCode` 按 `major*10000 + minor*100 + patch` 自动推导。
- `package.json` / `package-lock.json`：`npm run build`、`npm test` 前会由 `scripts/sync-version.mjs` 自动同步（也可以手动执行 `npm run version:sync`），供 npm 与 electron-builder 生成带版本号的安装包文件名。
- GitHub Actions Release：校验 tag 与 `version.json` 是否一致，不一致仅告警；构建产物命名使用发布 tag。

Android 工程位于 `android/`，使用 Android Studio 或 Gradle 8.7+ 打开构建（compileSdk 34，minSdk 26）。Web 构建产物 `android/app/src/main/assets/www/` 为生成物，不提交到 git。

GitHub Actions 构建 Android Release 需在仓库 Secrets 配置 `ANDROID_KEYSTORE_BASE64`（keystore 文件的 base64）、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。签名同时启用 v1/v2/v3 方案，发布页仅保留已签名的 `GiteeMate-<version>.apk`。

## 临时文件策略

所有本程序产生的临时/缓存文件都写入仓库根目录的 `tmp/`，不提交到 git：

- `tmp/vite/`：Vite 依赖预构建缓存（`vite.config.ts` 的 `cacheDir`）。
- `tmp/downloads/`：桌面端下载中的 `.part` 分片与断点元数据；完成后移动到用户选择/默认下载目录。
- `tmp/askpass/`：Git/SSH 一次性 askpass 脚本（每次运行后立即删除）。
- `tmp/ssh/`：SSH 测试时临时写出的私钥文件（仅当使用安全存储中的私钥内容时，测试结束立即删除，权限 600）。
- `tmp/user-data/`：开发模式下 Electron 的 `userData`（会话、缓存、安全存储文件 `secure-store.json`、`known_hosts`），打包后使用系统标准应用数据目录。
- `tmp/electron-cache/`、`tmp/*.log`：依赖下载缓存与本地调试日志。

`.gitignore` 忽略 `tmp/`、`dist/`、`release/`、`node_modules/` 以及 Android 生成目录。

## 功能概览

- **多账号**：私人令牌 / OAuth 授权码、账号列表与状态（正常/令牌失效/权限不足/限流/网络异常）、全局切换、编辑（别名/分组/令牌/缓存策略/默认排序）、删除（可选保留本地仓库关联）、校验、分组、备注、脱敏配置导入导出、加密备份与恢复。令牌仅存储在系统安全存储（桌面端 `safeStorage`）或 Web/Android 端 AES-GCM 加密存储中，不落普通 JSON、日志或界面。
- **仓库**：分页加载、上拉加载更多、下拉刷新（触屏）、公开/私有/Fork/归档/组织/成员关系/语言/更新时间筛选、排序、搜索、收藏（含分组）、订阅、最近访问、Fork 上游对比、README/语言统计/克隆地址；筛选与排序按账号自动记忆。
- **代码**：分支/标签引用切换、目录浏览与面包屑、语法高亮与行号、文件内查找定位、换行切换、大文件分块懒加载、图片缩放预览、Markdown 标题大纲、二进制提示、复制路径/下载链接/选中内容、单文件下载（桌面端续传）、目录 zip 归档下载、创建/编辑/删除文件（SHA 冲突提示、作者/提交者信息）、文件历史。
- **分支与标签**：分支列表与保护状态、新建分支、保护/取消保护、新建标签；**删除分支、删除标签在 Gitee OpenAPI v5 中无对应端点**，界面明确提示并提供网页入口（不伪造可用按钮）。
- **提交**：按分支/路径/作者/日期过滤、分页、提交详情（父提交、统计、变更文件 diff、关联引用解析、Gitee 打开/补丁下载）。
- **Issue**：列表筛选（状态/标签/负责人/创建者/里程碑/时间/关键词/排序）与筛选记忆、批量关闭/重新打开、详情、创建/编辑（表单草稿自动保存）、评论（Markdown、草稿自动保存、编辑/删除、图片链接插入；**附件上传接口不存在**时给出降级指引）、关闭/重新打开、标签与里程碑管理、关联 PR 展示、关注入口降级说明。
- **Pull Request**：列表筛选与筛选记忆、批量关闭/重新打开、详情、创建（含跨 Fork 提示、草稿自动保存）、普通与行内评论（草稿自动保存、接口不支持定位时自动降级为普通评论）、合并（merge/squash/rebase、确认与冲突/保护/权限原因提示）、关闭/重新打开、审查与测试状态（来自 assignees/testers 的 accept 字段）、审查/测试通过操作、检查项（check-runs）、关联 Issue、操作日志、变更文件 diff 过滤。
- **Release**：列表/详情、创建/编辑（表单草稿自动保存）/删除（删除标签需网页操作）、附件上传/下载/删除（下载走 API 附件端点并支持断点续传）、可执行文件风险提示。
- **成员与设置**：协作者增删改权限、分支保护与保护规则（创建/更新/删除）、Webhook 增删改与测试（密钥仅提交时不回显、不存储）、仓库基础设置（可见性变更二次确认）。
- **SSH**：公钥列表/添加/删除（指纹本地计算）、本地私钥路径/Agent、口令与私钥内容的安全存储、Gitee 主机指纹首次确认与变更告警、SSH 连接测试、远程地址展示与本地仓库地址切换。
- **本地 Git（桌面端）**：环境检测（Git/SSH 版本）、克隆（实时进度、取消清理、认证通过临时 askpass）、关联已有仓库、工作区状态（porcelain 解析）、暂存/取消暂存/提交/丢弃（二次确认）、拉取/推送/强制推送（二次确认）、分支查看/切换/创建/删除/合并/变基、提交历史与提交图、diff（工作区/暂存/提交）、远端地址修改、`git gc`、`git fsck`、完整操作日志。远程同步支持抓取（Fetch）、拉取（Pull）、推送（Push）、强制推送（force-with-lease）、发布分支（push --set-upstream）与远程分支检出；分支页签支持标签创建/删除/推送。提交历史支持按路径/作者/关键字筛选、提交文件清单、单文件历史、Blame 逐行追溯、任意引用对比，以及 Amend、Reset（soft/mixed/hard）、Revert、Cherry-pick；发生合并/变基/拣选/撤销冲突时可一键采用 ours/theirs 并支持 Abort/Continue 操作收尾。新增文件可查看内容（文本代码与图片）、未跟踪文件可一键加入跟踪，支持忽略文件/目录（写入 `.gitignore` 或 `.git/info/exclude`）与已忽略文件查看、`git rm` 删除跟踪文件、变更文件本地自定义分组（不改变 Git 状态）；支持 Git Stash 按文件勾选储藏、查看储藏内文件列表与差异、单文件恢复、应用/弹出/删除/清空全部，以及 diff 按块（hunk）暂存、取消暂存与丢弃。本地仓库页面提供「命令说明」弹窗，将页面每个按钮对应到 Git 命令与功能说明（数据见 `src/shared/gitCommandReference.ts`）。全部 Git 操作通过参数数组与 `shell:false` 执行，不拼接 Shell 字符串。
- **下载**：任务队列与并发控制、进度/速度/ETA、暂停/继续/取消/重试、下载目录显示与打开、任务统计与状态筛选、文件名校验与重名自动追加序号、路径安全检查、磁盘空间检查、可执行文件风险确认、SHA-256 校验、桌面端 Range 断点续传（不支持 Range 时自动重下）、Web 端浏览器保存回退、Android 端保存到系统 Download 目录。
- **通知**：通知列表（未读/已读/类型筛选与筛选记忆）、单条与全部已读、点击跳转仓库/Issue/PR/Release、轮询刷新（不宣称实时推送）、通知与限流状态中心、桌面/浏览器提醒（免打扰、事件类型、按账号开关、轮询间隔）。
- **搜索**：综合/仓库/Issue 与 PR/提交/代码/历史；高级限定词（`repo:` `author:` `label:` `state:` `type:` `language:`）解析并透传；服务端与本地结果来源区分；提交搜索基于仓库提交列表筛选（最多 3 页）；代码搜索无接口时跳转 Gitee 网页；历史记录可逐条删除/清空；本地建议。
- **数据与安全**：IndexedDB 分层缓存（缓存优先 + 过期 + 离线回退）、按账号/仓库清理、数据版本与顺序迁移、AES-GCM + PBKDF2 加密备份/迁移/恢复（错误密码不改动数据）、应用锁（PIN/密码 PBKDF2 哈希、后台/闲置/手动锁定、忘记密码重置）、隐私模式、安全检测（Android Root/调试/截屏标记）、凭据清理、日志保留上限与轮转。
- **日志与诊断**：操作/网络/Git 日志、筛选、详情、导出（JSON/文本，导出前再次脱敏）、清理；诊断包收集版本/平台/系统/网络/Git/账号状态/缓存统计/最近错误，仓库名与路径默认隐藏、账号可匿名化，需手动发送。
- **主题与体验**：浅色/深色/跟随系统（桌面端系统标题栏、窗口边框与背景同步主题，原生菜单随应用语言切换并默认隐藏（按 Alt 显示））、中英文完整语言包、字号与列表密度、响应式移动端布局（抽屉导航、底部导航、安全区域）、全局快捷命令面板（Ctrl/Cmd+K 搜索页面、命令、全部可访问仓库与当前仓库/收藏文件名）、可选多标签页模式（默认单标签页，可在设置中开启）、键盘可达性（跳转主内容、焦点样式、Esc 关闭）、加载/空/错误/限流/离线/缓存过期等状态。

## 接口能力边界

Gitee OpenAPI v5 未提供的能力不会伪装成可用按钮，统一按 `src/shared/capabilities.ts` 的能力注册表降级并在界面说明：

- 删除远程分支、删除标签（无 DELETE 端点）→ 网页入口。
- 代码搜索（无搜索代码端点）→ 跳转 Gitee 网页搜索。
- Issue 附件上传、Issue 订阅/关注（无端点）→ 复制图片链接 / 网页操作。
- Release 草稿状态（模型无 draft 字段）→ 仅支持 `prerelease`。
- 通知实时推送 → 前台轮询。
- Gitee Go 流水线 → 后续迭代，不提供假入口。

完整端点核对结果见 `docs/api-verification.md`；安全设计见 `docs/security.md`；发布检查见 `docs/release-checklist.md`。

## 软件免责声明

本软件为个人兴趣爱好开发产物，仅供个人学习、娱乐、非商业性质免费使用。

本人对本软件享有全部合法知识产权，未经作者本人书面许可，任何单位及个人不得对本软件进行二次开发、修改、复刻、衍生创作，不得将本软件及相关资源用于商业盈利、引流变现、付费售卖等一切牟利行为，严禁任何违规商用、二次开发及非法传播行为。

本软件无任何商业用途及商业服务属性，使用者在使用本软件的过程中，需自觉遵守当地法律法规及网络使用规范。因违规使用、私自篡改软件内容、非法商用、不当操作软件所造成的一切直接或间接损失、法律责任、纠纷风险等，均由使用者本人自行承担，软件作者不承担任何连带法律责任与相关后果。

凡下载、安装、使用本软件，即代表本人已完整阅读、理解并自愿接受本声明全部条款。

## 许可证

MIT。使用 Vue、Element Plus、Dexie、markdown-it、DOMPurify、highlight.js、Electron、Vitest 等开源组件，均为 MIT/Apache-2.0/BSD 等宽松许可证。
