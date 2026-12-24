# GiteeMate 安全说明

## 1. 资产与威胁模型

| 资产 | 风险 | 保护措施 |
|---|---|---|
| Gitee 私人令牌 / OAuth 访问令牌 | 泄露后可直接访问账号仓库与协作数据 | 仅存入安全存储；不进入 Pinia 持久状态、`localStorage`、URL、日志、备份（除非用户显式勾选加密备份） |
| SSH 私钥与口令 | 泄露后可访问代码仓库 | 默认只保存路径不读取内容；如用户主动保存，使用系统安全存储加密；SSH 测试时临时文件位于 `tmp/ssh` 并在测试结束立即删除 |
| 应用锁 PIN / 密码 | 本地越权查看 | 仅保存 PBKDF2-SHA256 哈希与随机盐（15 万次迭代），不保存明文；锁定状态下不渲染主界面 |
| Webhook 密钥 | 伪造回调请求 | 仅随创建/更新请求提交，不进入前端模型、列表、缓存、日志 |
| 日志 / 诊断包 / 备份 | 二次泄露 | 统一脱敏模块；日志与导出前再次脱敏；诊断包默认隐藏仓库名、路径、账号 login；备份整体 AES-GCM 加密 |
| 本地仓库与下载文件 | 路径穿越、覆盖重要文件、执行恶意程序 | 文件名净化、拒绝目录穿越、自动重名追加序号、路径校验、可执行文件风险提示且不自动运行 |

假设：用户设备操作系统与浏览器本身可信；应用锁不能替代系统级安全，也不能防御已控制操作系统的攻击者。Web 端无法使用系统密钥链，令牌由不可导出的设备密钥（AES-GCM 256）加密后存放在 IndexedDB 中，建议为设备设置系统登录密码。

## 2. 加密方案

- **传输**：所有 API、OAuth、下载与外部链接仅使用 HTTPS；外部链接仅允许 `http/https` 协议。
- **桌面端安全存储**：Electron 主进程使用 `safeStorage.encryptString`（Windows 下为 DPAPI）加密后写入 `userData/secure-store.json`；若系统加密不可用，退化为本机随机密钥文件的 AES-256-GCM。
- **Web / Android WebView**：设备密钥通过 Web Crypto 生成（`extractable=false` 的 AES-GCM 256 密钥，保存在 IndexedDB），令牌以 AES-GCM 加密存储；Android 壳同时提供 `EncryptedSharedPreferences` 原生桥接，前端优先使用之。
- **备份**：用户口令经 PBKDF2-SHA256（21 万次迭代、16 字节随机盐）派生 AES-256 密钥；每次加密使用 12 字节随机 IV；密文包含认证标签。错误密码或篡改会在解密阶段失败（`DECRYPT_FAILED`），导入逻辑在任何写入前完成解密校验，失败不会改动现有数据。
- **应用锁**：PBKDF2-SHA256（15 万次迭代）哈希 + 随机盐；忘记密码只能通过「重置应用」清空本机数据恢复，防止绕过。

## 3. 令牌与授权

- 令牌通过 `Authorization: token <token>` 请求头发送；Gitee 若返回 401 自动回退为官方 `access_token` 参数；回退状态记录在账号元数据中，不记录令牌值。
- 令牌输入框为密码类型；界面、提示、日志、错误、导出文件均只显示 `前4****后4` 形式（且已知令牌值在日志模块中按值替换）。
- 删除账号会清除其令牌、缓存、收藏、最近访问、搜索历史、下载记录；本地仓库关联按用户勾选决定是否保留。
- 清除凭据会删除全部账号令牌、SSH 口令与安全存储中的私钥内容，账号状态置为无效。
- 权限最小化：OAuth 授权默认只勾选必要 scope（user_info、projects、pull_requests、issues、notes、keys、hook、groups），用户可自行取消勾选；写操作按令牌 scope 与仓库 `permission` 决定是否展示与执行。

## 4. 日志与脱敏

- 脱敏模块（`src/shared/redact.ts`）处理：`token`/`access_token`/`password`/`secret`/`client_secret`/`private_key` 等键名与键值模式、`Authorization` 头、`Bearer/token/Basic` 认证串、URL 内嵌账号密码、SSH 私钥块；已注册的已知令牌值按值替换；可选邮箱脱敏。
- 网络日志不记录请求头、请求体与完整 URL 查询串，只记录路径与 state/status/耗时/重试次数；路径中的 `access_token` 会被替换。
- Git 日志记录参数（脱敏后）、工作目录、退出码、耗时与截断输出；Token 与口令通过环境变量 + 临时 askpass 传递，不出现在命令行参数中，askpass 脚本在操作结束后删除。
- 日志导出前对所有条目再次执行深脱敏；日志达到保留上限（默认 3000 条）自动删除最旧条目；可按类型/时间/筛选结果清理。
- 诊断包：仅包含版本、平台、系统、网络状态、Git/SSH 版本、账号状态（不含令牌、邮箱；可匿名化）、缓存统计、日志计数、下载状态摘要与最近失败摘要；默认不包含仓库名与本地路径（开启后仍会脱敏令牌与邮箱），不会自动发送。

## 5. 渲染与前端安全

- Markdown 使用 `markdown-it`（`html: false`）渲染后经 `DOMPurify` 清洗，禁止 `script/iframe/form/style` 等标签与事件属性；链接仅允许 http/https 并由系统浏览器打开（`noopener,noreferrer`）。
- 代码高亮使用 `highlight.js` 并对所有内容做 HTML 转义；diff 以纯文本渲染。
- 所有 API 返回的 URL 均作为外部链接交给浏览器打开，不在应用内导航；Electron 中 `will-navigate` 与 `setWindowOpenHandler` 拦截外部导航并转交系统浏览器。
- 令牌不会拼接进页面 URL；OAuth 客户端密钥仅在授权流程会话期内使用（会话存储），用户主动勾选「记住」时写入本机安全存储。
- 应用锁开启时，锁定页覆盖整个应用，不渲染任何账号/仓库/通知内容。

## 6. Electron 安全边界

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；preload 仅通过 `contextBridge` 暴露白名单方法，不暴露 `ipcRenderer` 或 Node API。
- 生产构建对响应注入 CSP：`default-src 'self'; script-src 'self'; connect-src 'self' https://gitee.com https://*.gitee.com; img-src 'self' data: blob: https:; object-src 'none'; frame-src 'none'`。
- IPC 调用在主进程内做参数校验：路径必须为绝对路径、禁止空字节；Git 操作以固定 op 白名单构造参数数组（`shell:false`），分支名/文件列表/远端地址均校验，禁止以 `-` 开头的参数注入；超时、输出上限（5MB）与进程树取消（Windows 下 `taskkill /T /F`）。
- 下载器：重定向最多 5 次且仅允许 http/https；**跨域重定向自动丢弃认证头**（仅向 `gitee.com` 及子域发送令牌）；校验文件名与目标路径；检查磁盘剩余空间（保留 50MB 余量）；下载完成后计算整文件 SHA-256；可执行文件（exe/msi/apk/脚本等）下载前要求二次确认，打开前再次确认，不自动执行。
- 开发模式 `userData` 指向 `tmp/user-data`，避免污染系统用户目录；打包后使用系统标准应用数据目录。

## 7. Git 与 SSH 安全

- 所有 Git 命令在用户显式选择的目录中执行；克隆前校验目标目录为空或不存在，取消克隆时仅清理本次新建的目标目录。
- 不执行仓库中的钩子、安装脚本或未知程序；不通过 Shell 字符串拼接；`--` 分隔文件路径；分支/引用名拒绝 `-` 前缀、空白与 `..`。
- 危险操作（丢弃修改、删除本地分支、强制推送、`gc`、删除账号/Release/Webhook/协作者、修改仓库可见性、关闭/合并等）均二次确认并说明影响。
- 认证：HTTPS 使用临时 askpass（环境变量传递，脚本执行后删除）；SSH 使用 `GIT_SSH_COMMAND` 指定 `-i` 私钥与 `StrictHostKeyChecking=accept-new`，默认 `BatchMode=yes` 避免挂起。
- SSH 主机指纹：首次连接前 `ssh-keyscan` 获取并由用户核对确认（SHA256），保存在本机设置中；测试连接时出现 `REMOTE HOST IDENTIFICATION HAS CHANGED` 会返回 `SSH_HOST_KEY_MISMATCH` 并提示风险。
- 输出与日志均脱敏并截断；私钥/口令不进入日志、导出与诊断包。

## 8. 数据删除

| 操作 | 效果 |
|---|---|
| 删除单个账号 | 删除令牌、账号配置、该账号缓存/收藏/最近访问/搜索历史/下载记录；本地仓库关联可选保留 |
| 清理该账号本地数据 | 删除该账号缓存、收藏、最近访问、搜索历史、下载记录，保留账号与令牌 |
| 清除全部令牌 | 删除所有账号令牌，账号状态置为无效，需重新授权 |
| 清除缓存/日志/下载记录 | 分别清空对应表，不删除已保存到磁盘的下载文件 |
| 清除全部本地数据 | 清空 localStorage/sessionStorage、IndexedDB、安全存储并重新加载页面 |
| 忘记应用锁密码 | 仅可通过重置应用清空本机全部数据后恢复使用 |

## 9. 已知限制

- Web 端设备密钥与密文同处 IndexedDB，能访问浏览器配置的攻击者可读取密文，安全性依赖系统登录与浏览器沙箱；高敏感场景建议使用桌面端。
- 桌面端 `safeStorage` 在部分 Linux 桌面环境可能退化为本机密钥文件加密，安全强度取决于文件权限。
- SSH 口令测试通过 `SSH_ASKPASS` 实现，部分旧版 Windows OpenSSH 对 `SSH_ASKPASS_REQUIRE` 支持不完整，可能超时失败；建议此类密钥使用 ssh-agent。
- Android 壳未内置本地 Git；文件下载沿用 WebView 下载/桥接能力，受系统后台限制影响。
