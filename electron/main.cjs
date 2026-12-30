/* GiteeMate Electron 主进程：安全存储、受控文件/Git/SSH 桥接、下载器（断点续传）、系统通知 */
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  safeStorage,
  Notification,
  session,
  Menu,
  Tray,
  nativeTheme,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const {
  parseStatusPorcelain,
  parseBranchRefs,
  parseCommitLog,
  parseStashList,
  parseStashFiles,
  parseIgnoredFiles,
  parseBlamePorcelain,
  parseTagRefs,
  parseRemoteBranches,
  splitUnifiedDiff,
} = require('./lib/parse.cjs')

const isDev = !app.isPackaged
const PROJECT_ROOT = path.resolve(__dirname, '..')
const TMP_ROOT = isDev ? path.join(PROJECT_ROOT, 'tmp') : path.join(app.getPath('userData'), 'tmp')
if (isDev) {
  // 开发模式：Electron 的会话、缓存、日志等运行期文件统一放进仓库 tmp/（已加入 .gitignore）
  // 冒烟测试可通过环境变量指向独立目录，避免与正在运行的开发窗口共用单实例锁与 IndexedDB
  app.setPath('userData', process.env.GITEE_MATE_USER_DATA || path.join(TMP_ROOT, 'user-data'))
}

const DOWNLOAD_TMP = path.join(TMP_ROOT, 'downloads')
const ASKPASS_TMP = path.join(TMP_ROOT, 'askpass')
const SSH_TMP = path.join(TMP_ROOT, 'ssh')
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024
// 统一品牌图标：窗口/任务栏、托盘、安装包与桌面图标（build/icon.ico）保持一致
const ASSETS_DIR = path.join(__dirname, 'assets')
const APP_ICON = process.platform === 'win32' ? path.join(ASSETS_DIR, 'icon.ico') : path.join(ASSETS_DIR, 'icon.png')
const TRAY_ICON = process.platform === 'win32' ? path.join(ASSETS_DIR, 'tray.ico') : path.join(ASSETS_DIR, 'tray.png')

// 应用版本唯一来源：version.json（同时随应用打包）；读取失败再退回 Electron 的 package.json 版本
function readAppVersion() {
  const candidates = [path.join(PROJECT_ROOT, 'version.json'), path.join(app.getAppPath(), 'version.json')]
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim()
    } catch {
      /* try next */
    }
  }
  return app.getVersion()
}

const APP_VERSION = readAppVersion()

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function ensureTmpDirs() {
  for (const dir of [TMP_ROOT, DOWNLOAD_TMP, ASKPASS_TMP, SSH_TMP]) {
    try {
      ensureDir(dir)
      try {
        fs.chmodSync(dir, 0o700)
      } catch {
        // Windows 上忽略 chmod
      }
    } catch (error) {
      console.error('[GiteeMate] failed to create tmp dir', dir, error)
    }
  }
}

function nowIso() {
  return new Date().toISOString()
}

/* ============================== 脱敏 ============================== */
function redactText(input, extraSecrets = []) {
  let out = String(input == null ? '' : input)
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join('****')
  }
  out = out.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '$1 <redacted> $2')
  out = out.replace(/\b(authorization)\s*[:=]\s*([^\r\n]+)/gi, '$1: <redacted>')
  out = out.replace(/\b(Bearer|token|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi, '$1 <redacted>')
  out = out.replace(/\b(access_token|refresh_token|password|passwd|passphrase|secret|token|client_secret)=([^&\s"'<>]+)/gi, '$1=<redacted>')
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1$2:****@')
  return out
}

function limitText(text, maxBytes = MAX_OUTPUT_BYTES) {
  if (!text) return ''
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  return `${buf.subarray(0, maxBytes).toString('utf8')}\n…[output truncated ${buf.length - maxBytes} bytes]`
}

/* ============================== 子进程执行 ============================== */
const activeProcesses = new Map() // taskId -> { child, canceled, timedOut }
const activeDownloads = new Map() // id -> job

function killTree(child) {
  if (!child || child.killed) return
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill('SIGKILL')
    }
  } catch {
    try {
      child.kill()
    } catch {
      // ignore
    }
  }
}

function runProcess(bin, args, options = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const cwd = options.cwd
    const env = { ...process.env, ...(options.env || {}) }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let canceled = false
    let settled = false
    let child
    try {
      child = spawn(bin, args, { cwd, env, shell: false, windowsHide: true })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error && error.message), durationMs: 0, canceled: false, timedOut: false, spawnError: true })
      return
    }
    if (options.input !== undefined) {
      try {
        child.stdin.end(options.input)
      } catch {
        // ignore stdin write failures
      }
    }
    const taskId = options.taskId
    let timer = null
    const finish = (code, spawnError) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (taskId) activeProcesses.delete(taskId)
      if (options.collectRaw) {
        resolve({
          code: code == null ? -1 : code,
          rawStdout: stdout,
          rawStderr: stderr,
          durationMs: Date.now() - startedAt,
          canceled,
          timedOut,
        })
        return
      }
      resolve({
        code: code == null ? -1 : code,
        stdout: limitText(redactText(spawnError ? `${stdout}${spawnError.message}` : stdout, options.secrets)),
        stderr: limitText(redactText(spawnError ? `${stderr}${spawnError.message}` : stderr, options.secrets)),
        durationMs: Date.now() - startedAt,
        canceled,
        timedOut,
        ...(spawnError ? { spawnError: true } : {}),
      })
    }
    const abortStreams = () => {
      try {
        child.stdout?.destroy()
        child.stderr?.destroy()
        child.stdin?.destroy()
      } catch {
        // ignore stream teardown failures
      }
    }
    // 取消/超时立即结束等待：Windows 上 git 钩子等孙进程可能仍占用管道，
    // 不能依赖 close 事件，否则 UI 会一直处于忙碌状态
    const cancelTask = () => {
      if (settled) return
      canceled = true
      killTree(child)
      abortStreams()
      finish(-1)
    }
    if (taskId) {
      activeProcesses.set(taskId, {
        child,
        cancel: cancelTask,
        get canceled() {
          return canceled
        },
        get timedOut() {
          return timedOut
        },
      })
    }
    const timeoutMs = options.timeoutMs || 60000
    timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      killTree(child)
      abortStreams()
      finish(-1)
    }, timeoutMs)

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8')
      stdout = stdout.length < MAX_OUTPUT_BYTES * 2 ? stdout + text : stdout
      if (options.onOutput) options.onOutput({ stream: 'stdout', text })
    })
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8')
      stderr = stderr.length < MAX_OUTPUT_BYTES * 2 ? stderr + text : stderr
      if (options.onOutput) options.onOutput({ stream: 'stderr', text })
    })
    child.on('error', (error) => {
      finish(-1, error)
    })
    child.on('close', (code) => {
      finish(code)
    })
    if (options.onChild) options.onChild(child)
  })
}

function runRaw(bin, args, options = {}) {
  return runProcess(bin, args, { ...options, collectRaw: true })
}

/* ============================== 安全存储 ============================== */
function secureStorePath() {
  return path.join(app.getPath('userData'), 'secure-store.json')
}

function fallbackKeyPath() {
  return path.join(app.getPath('userData'), 'device.key')
}

function readSecureFile() {
  try {
    const raw = fs.readFileSync(secureStorePath(), 'utf8')
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function writeSecureFile(data) {
  const file = secureStorePath()
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function fallbackEncrypt(plain) {
  let key
  try {
    key = fs.readFileSync(fallbackKeyPath())
  } catch {
    key = crypto.randomBytes(32)
    fs.writeFileSync(fallbackKeyPath(), key, { mode: 0o600 })
  }
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v2:${iv.toString('base64')}:${enc.toString('base64')}:${tag.toString('base64')}`
}

function fallbackDecrypt(payload) {
  const parts = payload.split(':')
  if (parts.length !== 4) throw new Error('invalid encrypted payload')
  const key = fs.readFileSync(fallbackKeyPath())
  const iv = Buffer.from(parts[1], 'base64')
  const data = Buffer.from(parts[2], 'base64')
  const tag = Buffer.from(parts[3], 'base64')
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

function secureEncrypt(plain) {
  if (safeStorage.isEncryptionAvailable()) {
    return `v1:${safeStorage.encryptString(plain).toString('base64')}`
  }
  return fallbackEncrypt(plain)
}

function secureDecrypt(payload) {
  if (typeof payload !== 'string') throw new Error('invalid payload')
  if (payload.startsWith('v1:')) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable')
    return safeStorage.decryptString(Buffer.from(payload.slice(3), 'base64'))
  }
  if (payload.startsWith('v2:')) return fallbackDecrypt(payload)
  throw new Error('unknown encryption format')
}

/* ============================== 主窗口 ============================== */
let mainWindow = null
let tray = null
let isQuitting = false

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (!mainWindow.isVisible()) mainWindow.show()
  mainWindow.focus()
}

function createTray() {
  if (tray) return
  try {
    tray = new Tray(TRAY_ICON)
    tray.setToolTip('GiteeMate')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => showMainWindow() },
        { type: 'separator' },
        {
          label: '退出 GiteeMate',
          click: () => {
            isQuitting = true
            app.quit()
          },
        },
      ]),
    )
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
  } catch (error) {
    tray = null
    console.warn('[GiteeMate] 托盘图标初始化失败:', error)
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: themeBackground(),
    title: 'GiteeMate',
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show())

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowedDev = isDev && /^http:\/\/localhost:5173/.test(url)
    const allowedProd = url.startsWith('file://')
    if (!allowedDev && !allowedProd) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })

  if (isDev) {
    mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: details.responseHeaders })
    })
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173')
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https://gitee.com https://*.gitee.com",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-src 'self' file:",
    ].join('; ')
    mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      // 仅对应用主文档注入严格 CSP；HTML 预览宿主页需要执行内联引导脚本并由 iframe 加载同目录预览页
      if (details.url.endsWith('/html-preview.html')) {
        callback({ responseHeaders: details.responseHeaders })
        return
      }
      const headers = { ...(details.responseHeaders || {}), 'Content-Security-Policy': [csp] }
      callback({ responseHeaders: headers })
    })
    void mainWindow.loadFile(path.join(PROJECT_ROOT, 'dist', 'index.html'))
  }
  mainWindow.on('close', (event) => {
    // 存在托盘时关闭窗口仅隐藏到托盘，便于后台接收/查看通知；退出请使用托盘菜单或应用菜单
    if (!isQuitting && tray) {
      event.preventDefault()
      mainWindow.hide()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

/* ============================== 应用菜单（跟随软件语言） ============================== */
let appMenuLocale = ''
const isMac = process.platform === 'darwin'

function menuText(locale, zh, en) {
  return locale === 'en-US' ? en : zh
}

function buildApplicationMenu(locale) {
  const t = (zh, en) => menuText(locale, zh, en)
  const template = []
  if (isMac) {
    template.push({
      label: 'GiteeMate',
      submenu: [
        { role: 'about', label: t('关于 GiteeMate', 'About GiteeMate') },
        { type: 'separator' },
        { role: 'hide', label: t('隐藏 GiteeMate', 'Hide GiteeMate') },
        { role: 'hideOthers', label: t('隐藏其他', 'Hide Others') },
        { role: 'unhide', label: t('显示全部', 'Show All') },
        { type: 'separator' },
        { role: 'quit', label: t('退出 GiteeMate', 'Quit GiteeMate') },
      ],
    })
  }
  template.push(
    {
      label: t('文件', 'File'),
      submenu: isMac
        ? [{ role: 'close', label: t('关闭窗口', 'Close Window') }]
        : [{ role: 'quit', label: t('退出', 'Quit') }],
    },
    {
      label: t('编辑', 'Edit'),
      submenu: [
        { role: 'undo', label: t('撤销', 'Undo') },
        { role: 'redo', label: t('重做', 'Redo') },
        { type: 'separator' },
        { role: 'cut', label: t('剪切', 'Cut') },
        { role: 'copy', label: t('复制', 'Copy') },
        { role: 'paste', label: t('粘贴', 'Paste') },
        { role: 'selectAll', label: t('全选', 'Select All') },
      ],
    },
    {
      label: t('视图', 'View'),
      submenu: [
        { role: 'reload', label: t('重新加载', 'Reload') },
        { role: 'forceReload', label: t('强制重新加载', 'Force Reload') },
        { role: 'toggleDevTools', label: t('开发者工具', 'Developer Tools') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('实际大小', 'Actual Size') },
        { role: 'zoomIn', label: t('放大', 'Zoom In') },
        { role: 'zoomOut', label: t('缩小', 'Zoom Out') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('切换全屏', 'Toggle Full Screen') },
      ],
    },
    {
      label: t('窗口', 'Window'),
      submenu: [
        { role: 'minimize', label: t('最小化', 'Minimize') },
        { role: 'close', label: t('关闭', 'Close') },
      ],
    },
  )
  return Menu.buildFromTemplate(template)
}

function applyApplicationMenu(locale) {
  const next = String(locale || '').toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN'
  if (next === appMenuLocale && Menu.getApplicationMenu()) return
  appMenuLocale = next
  Menu.setApplicationMenu(buildApplicationMenu(next))
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || isMac) continue
    // Windows/Linux 默认隐藏菜单栏，按 Alt 可查看本地化菜单，避免浅色菜单条常驻深色界面
    win.setAutoHideMenuBar(true)
    win.setMenuBarVisibility(false)
  }
}

/* ============================== 主题同步（窗口边框/菜单/背景） ============================== */
const THEME_BG = { light: '#f5f6f8', dark: '#101216' }

function themeBackground() {
  return nativeTheme.shouldUseDarkColors ? THEME_BG.dark : THEME_BG.light
}

function applyNativeTheme(mode) {
  const source = mode === 'light' || mode === 'dark' ? mode : 'system'
  nativeTheme.themeSource = source
  const bg = themeBackground()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.setBackgroundColor(bg)
  }
}

function registerThemeIpc() {
  ipcMain.on('app:setTheme', (_event, mode) => {
    applyNativeTheme(mode)
  })
  ipcMain.on('app:setLocale', (_event, locale) => {
    applyApplicationMenu(locale)
  })
  nativeTheme.on('updated', () => {
    const bg = themeBackground()
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.setBackgroundColor(bg)
    }
  })
}

/* ============================== 文件相关 IPC ============================== */
function registerFileIpc() {
  ipcMain.handle('app:getTmpDir', () => TMP_ROOT)
  ipcMain.handle('app:getDownloadsDir', () => app.getPath('downloads'))
  ipcMain.handle('app:getSystemInfo', () => ({
    platform: process.platform,
    arch: process.arch,
    osType: os.type(),
    osRelease: os.release(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    appVersion: APP_VERSION,
  }))

  ipcMain.handle('secure:get', (_event, key) => {
    const file = readSecureFile()
    if (!(key in file)) return null
    try {
      return secureDecrypt(file[key])
    } catch {
      return null
    }
  })
  ipcMain.handle('secure:set', (_event, key, value) => {
    if (typeof key !== 'string' || typeof value !== 'string') throw new Error('invalid secure store args')
    const file = readSecureFile()
    file[key] = secureEncrypt(value)
    writeSecureFile(file)
  })
  ipcMain.handle('secure:delete', (_event, key) => {
    const file = readSecureFile()
    if (key in file) {
      delete file[key]
      writeSecureFile(file)
    }
  })
  ipcMain.handle('secure:clear', () => {
    writeSecureFile({})
  })

  ipcMain.handle('fs:chooseDirectory', async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, {
      title: options.title || '选择目录',
      defaultPath: options.defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
  })
  ipcMain.handle('fs:chooseFile', async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, {
      title: options.title || '选择文件',
      filters: Array.isArray(options.filters) ? options.filters : undefined,
      properties: ['openFile'],
    })
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0]
  })
  ipcMain.handle('fs:chooseSavePath', async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const defaultName = sanitizeFileNameBasic(options.defaultName || 'download.bin')
    const dir = options.defaultDir || app.getPath('downloads')
    const result = await dialog.showSaveDialog(win, {
      title: '选择保存位置',
      defaultPath: path.join(dir, defaultName),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    })
    return result.canceled || !result.filePath ? null : result.filePath
  })
  ipcMain.handle('fs:pathExists', (_event, targetPath) => {
    try {
      return fs.existsSync(targetPath)
    } catch {
      return false
    }
  })
  ipcMain.handle('fs:isDirectoryEmpty', (_event, targetPath) => {
    try {
      if (!fs.existsSync(targetPath)) return true
      const stat = fs.statSync(targetPath)
      if (!stat.isDirectory()) return false
      return fs.readdirSync(targetPath).length === 0
    } catch {
      return false
    }
  })
  ipcMain.handle('fs:ensureDir', (_event, targetPath) => {
    validateAbsolutePath(targetPath)
    ensureDir(targetPath)
  })
  ipcMain.handle('fs:readTextFile', (_event, payload = {}) => {
    validateAbsolutePath(payload.path)
    const stat = fs.statSync(payload.path)
    if (!stat.isFile()) throw new Error('不是文件')
    const maxBytes = Number(payload.maxBytes) || 256 * 1024
    if (stat.size > maxBytes) throw new Error(`文件过大（超过 ${maxBytes} 字节）`)
    return fs.readFileSync(payload.path, 'utf8')
  })
  ipcMain.handle('fs:readFilePreview', (_event, payload = {}) => {
    validateAbsolutePath(payload.path)
    const stat = fs.statSync(payload.path)
    if (!stat.isFile()) throw new Error('不是文件')
    const ext = path.extname(payload.path).toLowerCase()
    const imageMimes = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.bmp': 'image/bmp',
      '.ico': 'image/x-icon',
      '.svg': 'image/svg+xml',
    }
    const imageMime = imageMimes[ext]
    const defaultLimit = imageMime ? 2 * 1024 * 1024 : 512 * 1024
    const limit = Math.max(1024, Math.min(Number(payload.maxBytes) || defaultLimit, 4 * 1024 * 1024))
    if (stat.size > limit) return { kind: 'too-large', size: stat.size, limit, mime: imageMime }
    const buffer = fs.readFileSync(payload.path)
    if (imageMime) {
      return { kind: 'image', size: stat.size, mime: imageMime, dataUrl: `data:${imageMime};base64,${buffer.toString('base64')}` }
    }
    // UTF-16 BOM 文本按 UTF-16 解码，其余按 UTF-8 处理
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return { kind: 'text', size: stat.size, text: buffer.subarray(2).toString('utf16le') }
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
      const swapped = Buffer.from(buffer.subarray(2))
      swapped.swap16()
      return { kind: 'text', size: stat.size, text: swapped.toString('utf16le') }
    }
    if (buffer.subarray(0, 8192).includes(0)) {
      return { kind: 'binary', size: stat.size }
    }
    let text = buffer.toString('utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    return { kind: 'text', size: stat.size, text }
  })
  ipcMain.handle('fs:openPath', async (_event, targetPath) => {
    validateAbsolutePath(targetPath)
    return shell.openPath(targetPath)
  })
  ipcMain.handle('fs:showItemInFolder', (_event, targetPath) => {
    validateAbsolutePath(targetPath)
    shell.showItemInFolder(targetPath)
  })
  ipcMain.handle('fs:saveTextFile', async (event, payload = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const defaultName = sanitizeFileNameBasic(payload.defaultName || 'giteemate.txt')
    const result = await dialog.showSaveDialog(win, {
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), defaultName),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    })
    if (result.canceled || !result.filePath) return null
    fs.writeFileSync(result.filePath, String(payload.content || ''), 'utf8')
    return result.filePath
  })
  ipcMain.handle('shell:openExternal', async (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('only http/https URLs are allowed')
    await shell.openExternal(url)
  })
  ipcMain.handle('app:notificationShow', (_event, payload = {}) => {
    if (!Notification.isSupported()) return
    const notification = new Notification({
      title: String(payload.title || 'GiteeMate').slice(0, 120),
      body: String(payload.body || '').slice(0, 300),
      silent: false,
    })
    notification.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
        mainWindow.webContents.send('app:notification-clicked', { id: payload.id })
      }
    })
    notification.show()
  })
}

function validateAbsolutePath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) throw new Error('路径不能为空')
  if (targetPath.includes('\u0000')) throw new Error('路径非法')
  if (!path.isAbsolute(targetPath)) throw new Error('必须使用绝对路径')
}

function sanitizeFileNameBasic(input) {
  let name = String(input || '').split(/[\\/]/).pop() || ''
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').replace(/[. ]+$/, '')
  if (!name) name = 'download.bin'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = `_${name}`
  return name.slice(0, 180)
}

/* ============================== Git 相关 ============================== */
function quoteForCmd(value) {
  return `"${String(value).replace(/"/g, '')}"`
}

function createAskpass(envPrefix) {
  ensureDir(ASKPASS_TMP)
  const id = crypto.randomBytes(6).toString('hex')
  if (process.platform === 'win32') {
    const script = path.join(ASKPASS_TMP, `askpass-${id}.cjs`)
    const wrapper = path.join(ASKPASS_TMP, `askpass-${id}.cmd`)
    fs.writeFileSync(
      script,
      `const prompt = process.argv.slice(2).join(' ');\nconst out = /username/i.test(prompt) ? (process.env.${envPrefix}_USERNAME || '') : (process.env.${envPrefix}_PASSWORD || '');\nprocess.stdout.write(out + '\\n');\n`,
      { mode: 0o600 },
    )
    fs.writeFileSync(wrapper, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n${quoteForCmd(process.execPath)} ${quoteForCmd(script)} %*\r\n`, { mode: 0o600 })
    return { file: wrapper, cleanup: () => safeUnlink(script, wrapper) }
  }
  const script = path.join(ASKPASS_TMP, `askpass-${id}.sh`)
  fs.writeFileSync(
    script,
    `#!/bin/sh\ncase "$1" in *sername*) printf '%s\\n' "$${envPrefix}_USERNAME";; *) printf '%s\\n' "$${envPrefix}_PASSWORD";; esac\n`,
    { mode: 0o700 },
  )
  return { file: script, cleanup: () => safeUnlink(script) }
}

function safeUnlink(...files) {
  for (const file of files) {
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // ignore
    }
  }
}

function gitCredentialsEnv(payload) {
  const env = {}
  const cleanups = []
  if (payload && payload.token && payload.login) {
    env.GIT_TERMINAL_PROMPT = '0'
    env.GITEE_MATE_GIT_USERNAME = payload.login
    env.GITEE_MATE_GIT_PASSWORD = payload.token
    const askpass = createAskpass('GITEE_MATE_GIT')
    env.GIT_ASKPASS = askpass.file
    cleanups.push(askpass.cleanup)
  } else {
    env.GIT_TERMINAL_PROMPT = '0'
  }
  if (payload && payload.proxy) {
    env.HTTPS_PROXY = payload.proxy
    env.HTTP_PROXY = payload.proxy
    env.ALL_PROXY = payload.proxy
  }
  const knownHosts = path.join(app.getPath('userData'), 'known_hosts')
  if (payload && payload.sshKeyPath) {
    const keyPath = String(payload.sshKeyPath)
    if (/["\r\n]/.test(keyPath)) throw new Error('私钥路径包含非法字符')
    env.GIT_SSH_COMMAND = `ssh -i ${quoteShell(keyPath)} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${quoteShell(knownHosts)} -o BatchMode=yes`
  } else {
    env.GIT_SSH_COMMAND = `ssh -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${quoteShell(knownHosts)} -o BatchMode=yes`
  }
  return { env, cleanups }
}

function quoteShell(value) {
  if (process.platform === 'win32') return `"${String(value).replace(/"/g, '')}"`
  return `'${String(value).replace(/'/g, "'\\''")}'`
}

function validateGitCwd(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('工作目录不合法')
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('工作目录不存在')
  return cwd
}

function validateBranchName(branch) {
  if (typeof branch !== 'string' || !branch.trim()) throw new Error('分支名称不能为空')
  if (branch.startsWith('-') || /[\s~^:?*\[\\]/.test(branch) || branch.includes('..')) throw new Error('分支名称不合法')
  return branch
}

function validateStashRef(value) {
  const ref = typeof value === 'string' && value.trim() ? value.trim() : 'stash@{0}'
  if (!/^stash@\{\d+\}$/.test(ref)) throw new Error('Stash 引用不合法')
  return ref
}

function validateSha(value) {
  const sha = typeof value === 'string' ? value.trim() : ''
  if (!/^[0-9a-fA-F]{4,64}$/.test(sha)) throw new Error('提交 SHA 不合法')
  return sha
}

function validateGitRef(value) {
  const ref = typeof value === 'string' ? value.trim() : ''
  if (!ref || ref.length > 200 || ref.startsWith('-') || !/^[A-Za-z0-9_@][A-Za-z0-9._/@{}~^-]*$/.test(ref)) {
    throw new Error('Git 引用不合法')
  }
  return ref
}

function validateRemoteName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 80 || name.startsWith('-') || /[\s~^:?*\[\\]/.test(name)) throw new Error('远端名称不合法')
  return name
}

function validateTagName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 120 || name.startsWith('-') || /[\s~^:?*\[\\]/.test(name) || name.includes('..')) {
    throw new Error('标签名称不合法')
  }
  return name
}

function validateFileList(files) {
  if (!Array.isArray(files) || files.some((f) => typeof f !== 'string' || !f || f.includes('\u0000') || f.startsWith('-'))) throw new Error('文件列表不合法')
  return files
}

function buildGitLogPayload(op, args, cwd, result) {
  return {
    op,
    args: args.map((a) => redactText(a)),
    cwd: cwd || '',
    code: result.code,
    durationMs: result.durationMs,
    stdout: limitText(redactText(result.stdout || ''), 64 * 1024),
    stderr: limitText(redactText(result.stderr || ''), 64 * 1024),
    timestamp: nowIso(),
    canceled: !!result.canceled,
  }
}

async function resolveExecutable(name, extraCandidates = []) {
  const candidates = [name, ...extraCandidates]
  if (process.platform === 'win32') {
    const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
    if (name === 'ssh') candidates.push(path.join(windir, 'System32', 'OpenSSH', 'ssh.exe'))
    if (name === 'ssh-keyscan') candidates.push(path.join(windir, 'System32', 'OpenSSH', 'ssh-keyscan.exe'))
    if (name === 'ssh-keygen') candidates.push(path.join(windir, 'System32', 'OpenSSH', 'ssh-keygen.exe'))
  }
  for (const candidate of candidates) {
    if (!candidate) continue
    const result = await runProcess(candidate, name === 'ssh' || name === 'ssh-keyscan' ? ['-V'] : ['--version'], { timeoutMs: 4000 })
    if (!result.spawnError) return candidate
  }
  return null
}

async function inspectRepo(cwd) {
  const remote = await runProcess('git', ['remote', '-v'], { cwd, timeoutMs: 15000 })
  let remoteUrl
  for (const line of (remote.stdout || '').split('\n')) {
    const m = line.match(/^(\S+)\s+(.+)\s+\((fetch)\)$/)
    if (m) {
      remoteUrl = m[2]
      break
    }
  }
  const branchRes = await runProcess('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeoutMs: 15000 })
  let branch = (branchRes.stdout || '').trim()
  let detached = false
  if (branch === 'HEAD') {
    detached = true
    branch = ''
  }
  const nameRes = await runProcess('git', ['config', 'user.name'], { cwd, timeoutMs: 10000 })
  const emailRes = await runProcess('git', ['config', 'user.email'], { cwd, timeoutMs: 10000 })
  return {
    path: cwd,
    remoteUrl: remoteUrl || undefined,
    branch: branch || undefined,
    detached,
    userName: nameRes.code === 0 ? nameRes.stdout.trim() : '',
    userEmail: emailRes.code === 0 ? emailRes.stdout.trim() : '',
  }
}

async function detectRepoOperation(cwd) {
  const res = await runProcess('git', ['rev-parse', '--absolute-git-dir'], { cwd, timeoutMs: 5000 })
  const gitDir = res.code === 0 && res.stdout.trim() ? res.stdout.trim() : path.join(cwd, '.git')
  const exists = (name) => {
    try {
      return fs.existsSync(path.join(gitDir, name))
    } catch {
      return false
    }
  }
  if (exists('rebase-merge') || exists('rebase-apply')) return 'rebase'
  if (exists('MERGE_HEAD')) return 'merge'
  if (exists('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (exists('REVERT_HEAD')) return 'revert'
  return ''
}

async function gitStatusOp(cwd) {
  const raw = await runRaw('git', ['status', '--porcelain=v1', '-b', '-z'], { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) {
    return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  }
  const status = parseStatusPorcelain(raw.rawStdout)
  status.operation = await detectRepoOperation(cwd)
  if (status.upstream) {
    const countRes = await runProcess('git', ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'], { cwd, timeoutMs: 15000 })
    if (countRes.code === 0) {
      const parts = countRes.stdout.trim().split(/\s+/)
      status.behind = Number(parts[0]) || 0
      status.ahead = Number(parts[1]) || 0
    }
  }
  status.fetchedAt = nowIso()
  return { code: 0, stdout: JSON.stringify(status), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function gitBranchesOp(cwd) {
  const currentRes = await runProcess('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd, timeoutMs: 15000 })
  const current = currentRes.code === 0 ? currentRes.stdout.trim() : ''
  const raw = await runRaw('git', ['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(upstream:short)%09%(subject)', 'refs/heads'], { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  const branches = parseBranchRefs(raw.rawStdout, current)
  return { code: 0, stdout: JSON.stringify(branches), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function gitCommitsOp(cwd, options = {}) {
  const opts = typeof options === 'number' ? { limit: options } : options || {}
  const n = Math.max(1, Math.min(500, Number(opts.limit) || 60))
  const args = ['log', `-n${n}`, '--date=iso-strict', '--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s%x1e']
  if (typeof opts.author === 'string' && opts.author.trim()) args.push(`--author=${opts.author.trim()}`)
  if (typeof opts.keyword === 'string' && opts.keyword.trim()) args.push('--fixed-strings', `--grep=${opts.keyword.trim()}`)
  if (typeof opts.filePath === 'string' && opts.filePath.trim()) args.push('--', validateFileList([opts.filePath.trim()])[0])
  const raw = await runRaw('git', args, { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  const commits = parseCommitLog(raw.rawStdout)
  // 以当前分支的 upstream 为参照标记提交是否已推送：upstream..HEAD 区间内为仅本地提交
  const upstreamRef = await runRaw('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd, timeoutMs: 10000 })
  const upstream = upstreamRef.code === 0 ? upstreamRef.rawStdout.trim() : ''
  let unpushedSet = null
  if (upstream) {
    const ahead = await runRaw('git', ['rev-list', `${upstream}..HEAD`], { cwd, timeoutMs: 15000 })
    if (ahead.code === 0) unpushedSet = new Set(ahead.rawStdout.split(/\r?\n/).filter(Boolean))
  }
  for (const commit of commits) {
    commit.pushed = unpushedSet ? !unpushedSet.has(commit.sha) : false
  }
  return { code: 0, stdout: JSON.stringify(commits), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function gitTagListOp(cwd) {
  const raw = await runRaw('git', ['for-each-ref', 'refs/tags', '--format=%(refname:short)%1f%(objectname)%1f%(*objectname)%1f%(creatordate:iso-strict)%1f%(subject)'], { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  const tags = parseTagRefs(raw.rawStdout)
  return { code: 0, stdout: JSON.stringify(tags), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function gitRemoteBranchesOp(cwd) {
  const raw = await runRaw('git', ['for-each-ref', 'refs/remotes', '--format=%(refname:short)%1f%(objectname)%1f%(subject)'], { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  const branches = parseRemoteBranches(raw.rawStdout)
  return { code: 0, stdout: JSON.stringify(branches), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function gitIgnoredFilesOp(cwd) {
  const raw = await runRaw('git', ['status', '--porcelain=v1', '--ignored=matching', '-z'], { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  const files = parseIgnoredFiles(raw.rawStdout)
  return { code: 0, stdout: JSON.stringify(files), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function gitRemotesOp(cwd) {
  const raw = await runProcess('git', ['remote', '-v'], { cwd, timeoutMs: 15000 })
  if (raw.code !== 0) return { ...raw }
  const map = new Map()
  for (const line of raw.stdout.split('\n')) {
    const m = line.match(/^(\S+)\s+(.+)\s+\((fetch)\)$/)
    if (m && !map.has(m[1])) map.set(m[1], m[2])
  }
  const remotes = Array.from(map.entries()).map(([name, url]) => ({ name, url }))
  return { ...raw, stdout: JSON.stringify(remotes) }
}

async function gitStashListOp(cwd) {
  const raw = await runRaw('git', ['stash', 'list', '--format=%gd%x1f%H%x1f%aI%x1f%gs'], { cwd, timeoutMs: 30000 })
  if (raw.code !== 0) return { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
  const stashes = parseStashList(raw.rawStdout)
  return { code: 0, stdout: JSON.stringify(stashes), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
}

async function handleGitRun(event, payload) {
  const op = payload && payload.op
  const params = (payload && payload.params) || {}
  const sender = event.sender
  const startedAt = Date.now()
  const emitLog = (args, cwd, result) => {
    if (!sender.isDestroyed()) sender.send('git:log', buildGitLogPayload(op, args, cwd, result))
  }
  const sanitizedParams = { ...params }
  delete sanitizedParams.token
  delete sanitizedParams.password

  let args = []
  let cwd = ''
  let result = { code: -1, stdout: '', stderr: 'unsupported git operation', durationMs: 0, canceled: false, timedOut: false }
  const cleanups = []

  try {
    if (op === 'open') {
      cwd = validateGitCwd(params.path)
      if (!fs.existsSync(path.join(cwd, '.git'))) throw new Error('不是 Git 仓库（未找到 .git）')
      const info = await inspectRepo(cwd)
      result = { code: 0, stdout: JSON.stringify(info), stderr: '', durationMs: Date.now() - startedAt, canceled: false, timedOut: false }
      emitLog(['<inspect>'], cwd, result)
      return result
    }
    if (op === 'clone') {
      const url = String(params.url || '')
      if (!/^(https:\/\/|git@|ssh:\/\/)/.test(url)) throw new Error('仓库地址协议不受支持')
      const targetPath = params.targetPath
      validateAbsolutePath(targetPath)
      if (fs.existsSync(targetPath)) {
        const stat = fs.statSync(targetPath)
        if (!stat.isDirectory() || fs.readdirSync(targetPath).length > 0) throw new Error('目标目录已存在且不为空')
      }
      ensureDir(path.dirname(targetPath))
      const existedBefore = fs.existsSync(targetPath)
      args = ['clone', '--progress']
      if (params.branch) args.push('--branch', validateBranchName(params.branch))
      args.push('--', url, targetPath)
      const cred = gitCredentialsEnv({ login: params.login, token: params.token, sshKeyPath: params.sshKeyPath, proxy: params.proxy })
      cleanups.push(...cred.cleanups)
      const run = await runProcess('git', args, {
        cwd: path.dirname(targetPath),
        env: cred.env,
        timeoutMs: 30 * 60 * 1000,
        taskId: params.taskId,
        secrets: [params.token].filter(Boolean),
        onOutput: (chunk) => {
          if (params.taskId && !sender.isDestroyed()) sender.send('git:progress', { taskId: params.taskId, stream: chunk.stream, text: redactText(chunk.text, [params.token].filter(Boolean)) })
        },
      })
      if (run.code !== 0) {
        if (run.canceled && !existedBefore) {
          try {
            fs.rmSync(targetPath, { recursive: true, force: true })
          } catch {
            // ignore
          }
        }
        result = { ...run, stdout: '' }
        emitLog(args, path.dirname(targetPath), { ...run, stdout: '' })
        return result
      }
      const info = await inspectRepo(targetPath)
      result = { code: 0, stdout: JSON.stringify(info), stderr: run.stderr, durationMs: run.durationMs, canceled: false, timedOut: false }
      emitLog(args, path.dirname(targetPath), result)
      return result
    }

    cwd = validateGitCwd(params.path)
    const cred = gitCredentialsEnv({ login: params.login, token: params.token, sshKeyPath: params.sshKeyPath, proxy: params.proxy })
    cleanups.push(...cred.cleanups)
    const common = { cwd, env: cred.env, timeoutMs: 60000, secrets: [params.token].filter(Boolean) }

    switch (op) {
      case 'status':
        result = await gitStatusOp(cwd)
        emitLog(['status', '--porcelain=v1', '-b', '-z'], cwd, result)
        return result
      case 'branches':
        result = await gitBranchesOp(cwd)
        emitLog(['for-each-ref'], cwd, result)
        return result
      case 'commits':
        result = await gitCommitsOp(cwd, params)
        emitLog(['log', `-n${params.limit || 60}`], cwd, result)
        return result
      case 'graph':
        args = ['log', '--graph', '--oneline', '--decorate', `-n${Math.max(1, Math.min(300, Number(params.limit) || 80))}`]
        result = await runProcess('git', args, common)
        break
      case 'remotes':
        result = await gitRemotesOp(cwd)
        emitLog(['remote', '-v'], cwd, result)
        return result
      case 'stashes':
        result = await gitStashListOp(cwd)
        emitLog(['stash', 'list'], cwd, result)
        return result
      case 'stashPush': {
        args = ['stash', 'push']
        if (params.includeUntracked) args.push('--include-untracked')
        const message = typeof params.message === 'string' ? params.message.trim() : ''
        if (message) args.push('-m', message)
        const files = Array.isArray(params.files) ? validateFileList(params.files) : []
        if (files.length) args.push('--', ...files)
        result = await runProcess('git', args, { ...common, timeoutMs: 120000 })
        break
      }
      case 'stashFiles': {
        const ref = validateStashRef(params.ref)
        const stashCommon = { ...common, timeoutMs: 30000 }
        let shown = await runProcess('git', ['stash', 'show', '--name-status', '--include-untracked', '--format=', ref], stashCommon)
        if (shown.code !== 0 && /unknown option|usage: git stash show/i.test(`${shown.stderr || ''}${shown.stdout || ''}`)) {
          shown = await runProcess('git', ['stash', 'show', '--name-status', '--format=', ref], stashCommon)
        }
        if (shown.code !== 0) {
          result = shown
          break
        }
        result = { ...shown, stdout: JSON.stringify(parseStashFiles(shown.stdout || '')) }
        emitLog(['stash', 'show', '--name-status', ref], cwd, result)
        return result
      }
      case 'stashPop': {
        args = ['stash', 'pop', validateStashRef(params.ref)]
        result = await runProcess('git', args, { ...common, timeoutMs: 120000 })
        break
      }
      case 'stashApply': {
        args = ['stash', 'apply', validateStashRef(params.ref)]
        result = await runProcess('git', args, { ...common, timeoutMs: 120000 })
        break
      }
      case 'stashDrop': {
        args = ['stash', 'drop', validateStashRef(params.ref)]
        result = await runProcess('git', args, common)
        break
      }
      case 'stashClear':
        args = ['stash', 'clear']
        result = await runProcess('git', args, common)
        break
      case 'restoreStashFile': {
        const ref = validateStashRef(params.ref)
        const file = validateFileList([params.file])[0]
        let restored = await runProcess('git', ['restore', `--source=${ref}`, '--worktree', '--', file], common)
        if (restored.code !== 0) {
          const third = await runProcess('git', ['restore', `--source=${ref}^3`, '--worktree', '--', file], common)
          if (third.code === 0) restored = third
        }
        result = restored
        break
      }
      case 'stage':
        args = ['add', '-A', '--', ...validateFileList(params.files)]
        result = await runProcess('git', args, common)
        break
      case 'unstage':
        args = ['reset', '-q', 'HEAD', '--', ...validateFileList(params.files)]
        result = await runProcess('git', args, common)
        break
      case 'removeTracked': {
        const tracked = validateFileList(params.files)
        args = ['rm', '-f', '--', ...tracked]
        result = await runProcess('git', args, common)
        break
      }
      case 'resolveConflict': {
        const file = validateFileList([params.file])[0]
        const strategy = params.strategy === 'theirs' ? '--theirs' : '--ours'
        const checkout = await runProcess('git', ['checkout', strategy, '--', file], common)
        if (checkout.code !== 0) {
          result = checkout
          break
        }
        const add = await runProcess('git', ['add', '--', file], common)
        result = { ...add, stdout: `${checkout.stdout || ''}${add.stdout || ''}`, stderr: `${checkout.stderr || ''}${add.stderr || ''}` }
        break
      }
      case 'mergeAbort':
        args = ['merge', '--abort']
        result = await runProcess('git', args, common)
        break
      case 'rebaseAbort':
        args = ['rebase', '--abort']
        result = await runProcess('git', args, common)
        break
      case 'rebaseContinue':
        args = ['rebase', '--continue']
        result = await runProcess('git', args, { ...common, env: { ...common.env, GIT_EDITOR: 'true' }, timeoutMs: 5 * 60 * 1000 })
        break
      case 'cherryPickAbort':
        args = ['cherry-pick', '--abort']
        result = await runProcess('git', args, common)
        break
      case 'cherryPickContinue':
        args = ['cherry-pick', '--continue']
        result = await runProcess('git', args, { ...common, env: { ...common.env, GIT_EDITOR: 'true' }, timeoutMs: 5 * 60 * 1000 })
        break
      case 'revertAbort':
        args = ['revert', '--abort']
        result = await runProcess('git', args, common)
        break
      case 'revertContinue':
        args = ['revert', '--continue']
        result = await runProcess('git', args, { ...common, env: { ...common.env, GIT_EDITOR: 'true' }, timeoutMs: 5 * 60 * 1000 })
        break
      case 'discard': {
        const tracked = validateFileList(params.files || [])
        const untracked = validateFileList(params.untracked || [])
        const outputs = []
        let finalCode = 0
        let finalErr = ''
        for (const file of tracked) {
          const restore = await runProcess('git', ['restore', '--source=HEAD', '--staged', '--worktree', '--', file], common)
          if (restore.code !== 0) {
            const rm = await runProcess('git', ['rm', '-q', '--cached', '--ignore-unmatch', '--', file], common)
            const abs = path.resolve(cwd, file)
            if (abs.startsWith(cwd + path.sep)) {
              try {
                fs.rmSync(abs, { force: true })
              } catch {
                // ignore
              }
            }
            outputs.push(restore.stderr, rm.stderr)
            finalCode = restore.code
          }
        }
        for (const file of untracked) {
          const abs = path.resolve(cwd, file)
          if (!abs.startsWith(cwd + path.sep)) throw new Error('路径超出仓库目录')
          try {
            fs.rmSync(abs, { recursive: true, force: true })
          } catch (error) {
            finalCode = 1
            finalErr += `${String(error.message)}\n`
          }
        }
        result = { code: finalCode, stdout: outputs.join(''), stderr: finalErr, durationMs: Date.now() - startedAt, canceled: false, timedOut: false }
        break
      }
      case 'commit': {
        const message = String(params.message || '').trim()
        const options = params.options && typeof params.options === 'object' ? params.options : {}
        const extraFlags = []
        if (options.noVerify === true) extraFlags.push('--no-verify')
        if (options.allowEmpty === true) extraFlags.push('--allow-empty')
        if (options.signoff === true) extraFlags.push('--signoff')
        if (params.amend) {
          args = ['commit', '--amend', ...extraFlags]
          if (message) args.push('-m', message)
          else args.push('--no-edit')
        } else if (params.noEdit && !message) {
          args = ['commit', '--no-edit', ...extraFlags]
        } else {
          if (!message) throw new Error('提交信息不能为空')
          args = ['commit', ...extraFlags, '-m', message]
        }
        const taskId = typeof params.taskId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(params.taskId) ? params.taskId : undefined
        result = await runProcess('git', args, { ...common, timeoutMs: 30 * 60 * 1000, taskId })
        break
      }
      case 'reset': {
        const sha = validateSha(params.sha)
        const mode = params.mode === 'soft' || params.mode === 'hard' ? params.mode : 'mixed'
        args = ['reset', `--${mode}`, sha]
        result = await runProcess('git', args, common)
        break
      }
      case 'revert': {
        args = ['revert', '--no-edit', validateSha(params.sha)]
        result = await runProcess('git', args, { ...common, timeoutMs: 120000 })
        break
      }
      case 'cherryPick': {
        args = ['cherry-pick', validateSha(params.sha)]
        result = await runProcess('git', args, { ...common, timeoutMs: 120000 })
        break
      }
      case 'checkout': {
        const branch = validateBranchName(params.branch)
        args = params.create ? ['checkout', '-b', branch] : ['checkout', branch]
        result = await runProcess('git', args, common)
        break
      }
      case 'checkoutRemote': {
        const remoteBranch = validateBranchName(params.remoteBranch)
        const local = validateBranchName(params.local || remoteBranch.split('/').slice(1).join('/'))
        args = ['checkout', '-b', local, '--track', remoteBranch]
        result = await runProcess('git', args, common)
        break
      }
      case 'remoteBranches':
        result = await gitRemoteBranchesOp(cwd)
        emitLog(['for-each-ref', 'refs/remotes'], cwd, result)
        return result
      case 'deleteBranch': {
        const branch = validateBranchName(params.branch)
        args = ['branch', params.force ? '-D' : '-d', branch]
        result = await runProcess('git', args, common)
        break
      }
      case 'merge':
        args = ['merge', '--no-edit', validateBranchName(params.branch)]
        result = await runProcess('git', args, common)
        break
      case 'rebase':
        args = ['rebase', validateBranchName(params.branch)]
        result = await runProcess('git', args, { ...common, timeoutMs: 5 * 60 * 1000 })
        break
      case 'diff': {
        const mode = params.mode || 'worktree'
        if (mode === 'staged') args = ['diff', '--cached']
        else if (mode === 'commit') {
          if (!params.sha || !/^[0-9a-fA-F]{4,64}$/.test(String(params.sha))) throw new Error('提交 SHA 不合法')
          args = ['show', '--format=', '--patch', String(params.sha)]
        } else if (mode === 'stash') {
          args = ['stash', 'show', '--patch', validateStashRef(params.stash)]
        } else if (mode === 'compare') {
          args = ['diff', '--no-color', validateGitRef(params.base), validateGitRef(params.compare)]
        } else args = ['diff']
        if (params.file) args.push('--', ...validateFileList([params.file]))
        result = await runProcess('git', args, { ...common, timeoutMs: 60000 })
        break
      }
      case 'applyHunk': {
        const file = validateFileList([params.file])[0]
        const hunkIndex = Number(params.hunkIndex)
        const mode = params.mode
        if (!['stage', 'unstage', 'discard'].includes(mode)) throw new Error('不支持的按块操作')
        if (!Number.isInteger(hunkIndex) || hunkIndex < 0) throw new Error('改动块序号不合法')
        const diffArgs = mode === 'unstage' ? ['diff', '--no-color', '--cached', '--', file] : ['diff', '--no-color', '--', file]
        const diffRaw = await runRaw('git', diffArgs, { cwd, timeoutMs: 30000 })
        if (diffRaw.code !== 0) {
          result = { code: diffRaw.code, stdout: '', stderr: diffRaw.rawStderr, durationMs: diffRaw.durationMs, canceled: diffRaw.canceled, timedOut: diffRaw.timedOut }
          break
        }
        const sections = splitUnifiedDiff(diffRaw.rawStdout)
        const section = sections[0]
        if (!section || !section.hunks[hunkIndex]) throw new Error('未找到对应的改动块，请刷新差异后重试')
        const patch = `${section.header}\n${section.hunks[hunkIndex]}\n`
        args =
          mode === 'stage'
            ? ['apply', '--cached', '--whitespace=nowarn']
            : mode === 'unstage'
              ? ['apply', '--cached', '--reverse', '--whitespace=nowarn']
              : ['apply', '--reverse', '--whitespace=nowarn']
        result = await runProcess('git', args, { ...common, input: patch, timeoutMs: 60000 })
        break
      }
      case 'pull': {
        const remote = params.remote ? validateBranchName(params.remote) : ''
        const branch = params.branch ? validateBranchName(params.branch) : ''
        args = ['pull', '--no-edit']
        if (remote) args.push(remote)
        if (branch) args.push(branch)
        result = await runProcess('git', args, { ...common, timeoutMs: 10 * 60 * 1000 })
        break
      }
      case 'fetch': {
        const remote = params.remote ? validateRemoteName(params.remote) : ''
        args = remote ? ['fetch', '--prune', remote] : ['fetch', '--all', '--prune']
        result = await runProcess('git', args, { ...common, timeoutMs: 10 * 60 * 1000 })
        break
      }
      case 'push': {
        const remote = params.remote ? validateBranchName(params.remote) : 'origin'
        const branch = params.branch ? validateBranchName(params.branch) : ''
        args = ['push']
        if (params.force) args.push('--force-with-lease')
        if (params.setUpstream) args.push('--set-upstream')
        args.push(remote)
        if (branch) args.push(branch)
        result = await runProcess('git', args, { ...common, timeoutMs: 10 * 60 * 1000 })
        break
      }
      case 'remoteSet': {
        const name = validateRemoteName(params.name)
        const url = String(params.url || '')
        if (!(url.startsWith('https://') || url.startsWith('git@') || url.startsWith('ssh://'))) throw new Error('远端地址协议不受支持')
        args = ['remote', 'set-url', name, url]
        result = await runProcess('git', args, common)
        break
      }
      case 'remoteAdd': {
        const name = validateRemoteName(params.name)
        const url = String(params.url || '')
        if (!(url.startsWith('https://') || url.startsWith('git@') || url.startsWith('ssh://'))) throw new Error('远端地址协议不受支持')
        args = ['remote', 'add', name, url]
        result = await runProcess('git', args, common)
        break
      }
      case 'remoteRemove':
        args = ['remote', 'remove', validateRemoteName(params.name)]
        result = await runProcess('git', args, common)
        break
      case 'tags':
        result = await gitTagListOp(cwd)
        emitLog(['for-each-ref', 'refs/tags'], cwd, result)
        return result
      case 'tagCreate': {
        const name = validateTagName(params.name)
        const message = String(params.message || '').trim()
        args = ['tag']
        if (message) args.push('-a', '-m', message)
        args.push(name)
        if (params.ref) args.push(validateGitRef(params.ref))
        result = await runProcess('git', args, common)
        break
      }
      case 'tagDelete':
        args = ['tag', '-d', validateTagName(params.name)]
        result = await runProcess('git', args, common)
        break
      case 'tagPush': {
        const name = validateTagName(params.name)
        const remote = params.remote ? validateRemoteName(params.remote) : 'origin'
        args = ['push', remote, `refs/tags/${name}`]
        result = await runProcess('git', args, { ...common, timeoutMs: 10 * 60 * 1000 })
        break
      }
      case 'commitFiles': {
        const sha = validateSha(params.sha)
        const shown = await runProcess('git', ['show', '--name-status', '--format=', '--find-renames', sha], { ...common, timeoutMs: 30000 })
        if (shown.code !== 0) {
          result = shown
          break
        }
        result = { ...shown, stdout: JSON.stringify(parseStashFiles(shown.stdout || '')) }
        break
      }
      case 'blame': {
        const file = validateFileList([params.file])[0]
        const rev = params.rev ? validateGitRef(params.rev) : ''
        args = ['blame', '--line-porcelain']
        if (rev) args.push(rev)
        args.push('--', file)
        const raw = await runRaw('git', args, { cwd, env: common.env, timeoutMs: 60000 })
        if (raw.code !== 0) {
          result = { code: raw.code, stdout: '', stderr: raw.rawStderr, durationMs: raw.durationMs, canceled: raw.canceled, timedOut: raw.timedOut }
          break
        }
        const parsed = parseBlamePorcelain(raw.rawStdout, 2000)
        result = { code: 0, stdout: JSON.stringify({ file, rev: rev || undefined, lines: parsed.lines, truncated: parsed.truncated }), stderr: '', durationMs: raw.durationMs, canceled: false, timedOut: false }
        break
      }
      case 'ignoredFiles':
        result = await gitIgnoredFilesOp(cwd)
        emitLog(['status', '--porcelain', '--ignored=matching'], cwd, result)
        return result
      case 'ignorePath': {
        const rawFile = validateFileList([params.file])[0].split(String.fromCharCode(92)).join('/')
        let patternPath = rawFile
        if (params.directory) {
          const idx = rawFile.lastIndexOf('/')
          if (idx > 0) patternPath = rawFile.slice(0, idx)
        }
        const escapePart = (part) => part.replace(/([\\*?\[\]!# ])/g, (m) => '\\' + m)
        const pattern = '/' + patternPath.split('/').map(escapePart).join('/') + (params.directory ? '/' : '')
        let target
        if (params.local) {
          const gd = await runProcess('git', ['rev-parse', '--absolute-git-dir'], { cwd, timeoutMs: 5000 })
          const gitDir = gd.code === 0 && gd.stdout.trim() ? gd.stdout.trim() : path.join(cwd, '.git')
          ensureDir(path.join(gitDir, 'info'))
          target = path.join(gitDir, 'info', 'exclude')
        } else {
          target = path.join(cwd, '.gitignore')
        }
        const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
        const entries = existing.split(/\r?\n/).map((line) => line.trim())
        const added = !entries.includes(pattern)
        if (added) {
          const sep = existing.length && !existing.endsWith('\n') ? '\n' : ''
          fs.writeFileSync(target, existing + sep + pattern + '\n', 'utf8')
        }
        result = { code: 0, stdout: JSON.stringify({ pattern, file: target, added }), stderr: '', durationMs: Date.now() - startedAt, canceled: false, timedOut: false }
        emitLog(['ignore', pattern], cwd, result)
        return result
      }
      case 'gc':
        args = ['gc']
        result = await runProcess('git', args, { ...common, timeoutMs: 10 * 60 * 1000 })
        break
      case 'fsck':
        args = ['fsck', '--no-progress']
        result = await runProcess('git', args, { ...common, timeoutMs: 2 * 60 * 1000 })
        break
      default:
        throw new Error(`不支持的 Git 操作：${op}`)
    }
    emitLog(args, cwd, result)
    return result
  } catch (error) {
    result = { code: -1, stdout: '', stderr: error && error.message ? error.message : String(error), durationMs: Date.now() - startedAt, canceled: false, timedOut: false }
    emitLog(args, cwd, result)
    return result
  } finally {
    for (const cleanup of cleanups) {
      try {
        cleanup()
      } catch {
        // ignore
      }
    }
  }
}

async function handleGitCheck(_event, payload = {}) {
  const gitPath = typeof payload.gitPath === 'string' && payload.gitPath.trim() ? payload.gitPath.trim() : 'git'
  const gitRes = await runProcess(gitPath, ['--version'], { timeoutMs: 5000 })
  const gitInstalled = !gitRes.spawnError && gitRes.code === 0
  const versionMatch = (gitRes.stdout || gitRes.stderr || '').match(/git version\s+(\S+)/i)
  const sshBin = await resolveExecutable('ssh')
  let sshVersion = ''
  if (sshBin) {
    const sshRes = await runProcess(sshBin, ['-V'], { timeoutMs: 5000 })
    sshVersion = (sshRes.stderr || sshRes.stdout || '').trim().split('\n')[0] || ''
  }
  return {
    gitInstalled,
    gitVersion: gitInstalled ? (versionMatch ? versionMatch[1] : gitRes.stdout.trim()) : undefined,
    gitPath,
    sshInstalled: !!sshBin,
    sshVersion: sshVersion || undefined,
    error: gitInstalled ? undefined : gitRes.spawnError ? '未找到 Git 可执行文件' : gitRes.stderr || '未检测到 Git',
  }
}

function registerGitIpc() {
  ipcMain.handle('git:check', handleGitCheck)
  ipcMain.handle('git:run', handleGitRun)
  ipcMain.handle('git:cancel', (_event, payload = {}) => {
    const entry = activeProcesses.get(payload.taskId)
    if (entry) {
      if (typeof entry.cancel === 'function') entry.cancel()
      else killTree(entry.child)
    }
    return true
  })
}

/* ============================== SSH ============================== */
function sshFingerprintFromKeyLine(line) {
  let parts = String(line || '').trim().split(/\s+/)
  if (parts.length < 2) return null
  // ssh-keyscan 输出格式为 "host keytype base64 [comment]"，而 known_hosts/公钥文件为 "keytype base64 [comment]"
  if (parts.length >= 3 && !/^(ssh-|ecdsa-|sk-)/i.test(parts[0])) parts = parts.slice(1)
  if (parts.length < 2) return null
  const blob = Buffer.from(parts[1], 'base64')
  if (!blob.length) return null
  const digest = crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')
  return { keyType: parts[0], fingerprint: `SHA256:${digest}`, publicKey: parts.slice(0, 2).join(' ') }
}

async function handleSshScanHost(_event, host = 'gitee.com') {
  const safeHost = typeof host === 'string' && /^[a-zA-Z0-9.-]+$/.test(host) ? host : 'gitee.com'
  const bin = await resolveExecutable('ssh-keyscan')
  if (!bin) return { host: safeHost, fingerprint: '', known: false, error: '未找到 ssh-keyscan' }
  const result = await runProcess(bin, ['-T', '8', '-p', '22', safeHost], { timeoutMs: 12000 })
  const lines = (result.stdout || '').split('\n').filter((line) => line && !line.startsWith('#'))
  const parsed = lines.map(sshFingerprintFromKeyLine).filter(Boolean)
  if (!parsed.length) {
    return { host: safeHost, fingerprint: '', known: false, error: result.stderr || result.timedOut ? '连接超时或主机不可达' : '未获取到主机公钥' }
  }
  // 优先 ed25519，其次第一个
  const chosen = parsed.find((p) => p.keyType.includes('ed25519')) || parsed[0]
  return { host: safeHost, fingerprint: chosen.fingerprint, keyType: chosen.keyType, publicKey: chosen.publicKey, known: false }
}

async function handleSshTestKey(_event, params = {}) {
  const sshBin = await resolveExecutable('ssh')
  if (!sshBin) return { ok: false, output: '', errorCode: 'SSH_NOT_INSTALLED', errorMessage: '未找到 ssh 客户端' }
  ensureDir(SSH_TMP)
  let keyFile = ''
  let createdKeyFile = ''
  let askpass = null
  const cleanups = []
  try {
    if (params.keyContent && typeof params.keyContent === 'string') {
      if (!params.keyContent.includes('PRIVATE KEY')) throw new Error('私钥内容格式不正确')
      createdKeyFile = path.join(SSH_TMP, `key-${crypto.randomBytes(6).toString('hex')}`)
      fs.writeFileSync(createdKeyFile, params.keyContent, { mode: 0o600 })
      try {
        fs.chmodSync(createdKeyFile, 0o600)
      } catch {
        // ignore
      }
      keyFile = createdKeyFile
      cleanups.push(() => safeUnlink(createdKeyFile))
    } else if (params.keyPath && !params.useAgent) {
      validateAbsolutePath(params.keyPath)
      if (!fs.existsSync(params.keyPath)) throw new Error('私钥文件不存在')
      keyFile = params.keyPath
    }
    if (!keyFile && !params.useAgent) throw new Error('请选择私钥文件或启用 SSH Agent')

    const knownHosts = path.join(app.getPath('userData'), 'known_hosts')
    const args = [
      '-T',
      '-p', String(params.port || 22),
      '-o', 'PreferredAuthentications=publickey',
      '-o', 'IdentitiesOnly=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', `UserKnownHostsFile=${knownHosts}`,
      '-o', 'ConnectTimeout=10',
      '-o', 'NumberOfPasswordPrompts=1',
    ]
    if (keyFile) args.push('-i', keyFile)
    args.push(`${params.user || 'git'}@${params.host || 'gitee.com'}`)

    const env = { GIT_TERMINAL_PROMPT: '0' }
    if (params.passphrase) {
      askpass = createAskpass('GITEE_MATE_SSH')
      cleanups.push(askpass.cleanup)
      env.SSH_ASKPASS = askpass.file
      env.SSH_ASKPASS_REQUIRE = 'force'
      env.DISPLAY = 'gitee-mate:0'
      env.GITEE_MATE_SSH_PASSWORD = String(params.passphrase)
      args.unshift('-o', 'BatchMode=no')
    } else {
      args.unshift('-o', 'BatchMode=yes')
    }
    const result = await runProcess(sshBin, args, {
      env,
      timeoutMs: Math.max(5000, Number(params.timeoutMs) || 15000),
      secrets: [params.passphrase].filter(Boolean),
    })
    const output = `${result.stdout || ''}\n${result.stderr || ''}`.trim()
    const ok = /successfully authenticated|Hi .+!/i.test(output) || (result.code === 0 && /authenticated/i.test(output))
    if (ok) return { ok: true, output, exitCode: result.code, usedKeyPath: keyFile || undefined }
    let errorCode = 'SSH_AUTH_FAILED'
    let errorMessage = output.slice(0, 300) || result.stderr || 'SSH 认证失败'
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(output)) {
      errorCode = 'SSH_HOST_KEY_MISMATCH'
      errorMessage = '主机指纹与已记录的不一致：' + errorMessage
    } else if (result.timedOut) {
      errorCode = 'TIMED_OUT'
      errorMessage = 'SSH 连接超时'
    } else if (/Permission denied/i.test(output)) {
      errorCode = 'SSH_AUTH_FAILED'
      errorMessage = '认证被拒绝，请检查私钥、口令、公钥是否已添加到 Gitee 账号'
    }
    return { ok: false, output, exitCode: result.code, errorCode, errorMessage, usedKeyPath: keyFile || undefined }
  } catch (error) {
    return { ok: false, output: '', errorCode: 'SSH_ERROR', errorMessage: error && error.message ? error.message : String(error) }
  } finally {
    for (const cleanup of cleanups) {
      try {
        cleanup()
      } catch {
        // ignore
      }
    }
  }
}

function registerSshIpc() {
  ipcMain.handle('ssh:scanHost', handleSshScanHost)
  ipcMain.handle('ssh:testKey', handleSshTestKey)
}

/* ============================== 下载器 ============================== */
const DOWNLOAD_MAX_REDIRECTS = 5

function isGiteeHost(hostname) {
  return hostname === 'gitee.com' || hostname.endsWith('.gitee.com')
}

function parseContentRange(value) {
  if (!value) return null
  const m = String(value).match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i)
  if (!m) return null
  return { start: Number(m[1]), end: Number(m[2]), total: m[3] === '*' ? undefined : Number(m[3]) }
}

function metaPathFor(id) {
  return path.join(DOWNLOAD_TMP, `${id}.json`)
}
function partPathFor(id) {
  return path.join(DOWNLOAD_TMP, `${id}.part`)
}

function readDownloadMeta(id) {
  try {
    return JSON.parse(fs.readFileSync(metaPathFor(id), 'utf8'))
  } catch {
    return null
  }
}

function writeDownloadMeta(id, meta) {
  try {
    ensureDir(DOWNLOAD_TMP)
    fs.writeFileSync(metaPathFor(id), JSON.stringify(meta), { mode: 0o600 })
  } catch {
    // ignore
  }
}

function safeEmitDownload(sender, event) {
  try {
    if (sender && !sender.isDestroyed()) sender.send('download:progress', event)
  } catch {
    // ignore
  }
}

function dedupeTargetPath(dir, fileName) {
  let candidate = path.join(dir, fileName)
  if (!fs.existsSync(candidate)) return candidate
  const dot = fileName.lastIndexOf('.')
  const base = dot > 0 ? fileName.slice(0, dot) : fileName
  const ext = dot > 0 ? fileName.slice(dot) : ''
  for (let i = 1; i < 1000; i++) {
    candidate = path.join(dir, `${base} (${i})${ext}`)
    if (!fs.existsSync(candidate)) return candidate
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`)
}

async function runDownload(req, sender) {
  const id = req.id
  const controller = new AbortController()
  const job = { id, controller, stopReason: '', targetPath: req.targetPath, fileName: req.fileName }
  activeDownloads.set(id, job)
  const startedAt = Date.now()
  let lastEmitAt = 0
  let resolvedTarget = req.targetPath
  let partPath = ''
  let hash = null
  let downloadedBytes = 0
  let totalBytes
  let supportsRange = false
  let contentType
  let cleanupOnFinish = true
  const secrets = req.auth && req.auth.token ? [req.auth.token] : []

  const fail = (errorCode, errorMessage) => {
    safeEmitDownload(sender, { id, downloadedBytes, totalBytes, status: 'failed', errorCode, errorMessage: String(errorMessage || '').slice(0, 400) })
  }

  try {
    validateAbsolutePath(req.targetPath)
    const url = new URL(req.url)
    if (!/^https?:$/.test(url.protocol)) throw Object.assign(new Error('只允许 HTTP/HTTPS 下载'), { errorCode: 'VALIDATION_ERROR' })
    ensureDir(DOWNLOAD_TMP)
    partPath = partPathFor(id)

    // 目标路径处理
    const targetDir = path.dirname(req.targetPath)
    ensureDir(targetDir)
    if (req.resume) {
      const meta = readDownloadMeta(id)
      if (meta && meta.targetPath) resolvedTarget = meta.targetPath
    }
    if (!req.explicitPath && !req.resume) {
      resolvedTarget = dedupeTargetPath(targetDir, sanitizeFileNameBasic(req.fileName || path.basename(req.targetPath)))
    }

    // 续传准备
    let existingMeta = req.resume ? readDownloadMeta(id) : null
    let resumeFrom = 0
    if (req.resume && existingMeta && fs.existsSync(partPath)) {
      const stat = fs.statSync(partPath)
      if (existingMeta.supportsRange && stat.size > 0) {
        resumeFrom = stat.size
        totalBytes = existingMeta.totalBytes
        supportsRange = true
      } else {
        try {
          fs.truncateSync(partPath, 0)
        } catch {
          // ignore
        }
        resumeFrom = 0
      }
    } else {
      safeUnlink(partPath, metaPathFor(id))
      existingMeta = null
      resumeFrom = 0
    }

    // 请求（手动处理重定向，跨域丢弃认证头）
    let currentUrl = new URL(req.url)
    let response = null
    let redirects = 0
    let rangeRequested = resumeFrom > 0
    for (;;) {
      const headers = { 'User-Agent': `GiteeMate/${APP_VERSION}`, Accept: '*/*' }
      if (isGiteeHost(currentUrl.hostname)) {
        if (req.headers && req.headers.Authorization) headers.Authorization = req.headers.Authorization
        if (req.headers && req.headers.authorization) headers.Authorization = req.headers.authorization
      }
      if (rangeRequested) headers.Range = `bytes=${resumeFrom}-`
      response = await fetch(currentUrl.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location) break
        redirects++
        if (redirects > DOWNLOAD_MAX_REDIRECTS) {
          try {
            await response.body?.cancel()
          } catch {
            // ignore
          }
          throw Object.assign(new Error('重定向次数过多'), { errorCode: 'TOO_MANY_REDIRECTS' })
        }
        const nextUrl = new URL(location, currentUrl)
        if (!/^https?:$/.test(nextUrl.protocol)) throw Object.assign(new Error('重定向协议不受支持'), { errorCode: 'VALIDATION_ERROR' })
        try {
          await response.body?.cancel()
        } catch {
          // ignore
        }
        currentUrl = nextUrl
        continue
      }
      break
    }

    if (!response) throw new Error('下载请求失败')
    if (response.status === 416 && rangeRequested) {
      // Range 无效：从头重试一次
      try {
        await response.body?.cancel()
      } catch {
        // ignore
      }
      safeUnlink(partPath, metaPathFor(id))
      activeDownloads.delete(id)
      await runDownload({ ...req, resume: false }, sender)
      return
    }
    if (!response.ok) {
      const status = response.status
      const errorCode = status === 401 ? 'AUTH_INVALID' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 429 ? 'RATE_LIMITED' : `HTTP_${status}`
      try {
        await response.body?.cancel()
      } catch {
        // ignore
      }
      fail(errorCode, `HTTP ${status} ${response.statusText || ''}`)
      return
    }

    contentType = response.headers.get('content-type') || undefined
    const contentLength = Number(response.headers.get('content-length') || '') || undefined
    const contentRange = parseContentRange(response.headers.get('content-range'))
    const acceptRanges = (response.headers.get('accept-ranges') || '').toLowerCase()
    const etag = response.headers.get('etag') || undefined
    const lastModified = response.headers.get('last-modified') || undefined

    if (response.status === 206 && contentRange) {
      if (rangeRequested && contentRange.start !== resumeFrom) {
        // 返回的起始字节不一致，从头下载
        try {
          await response.body?.cancel()
        } catch {
          // ignore
        }
        safeUnlink(partPath, metaPathFor(id))
        activeDownloads.delete(id)
        await runDownload({ ...req, resume: false }, sender)
        return
      }
      resumeFrom = contentRange.start
      totalBytes = contentRange.total ?? totalBytes
      supportsRange = true
    } else if (response.status === 200) {
      if (rangeRequested) {
        // 服务端忽略 Range，从头写入
        resumeFrom = 0
        try {
          if (fs.existsSync(partPath)) fs.truncateSync(partPath, 0)
        } catch {
          // ignore
        }
      }
      totalBytes = contentLength
      supportsRange = acceptRanges.includes('bytes')
    } else {
      totalBytes = contentLength
      supportsRange = acceptRanges.includes('bytes')
    }

    // 磁盘空间检查
    if (totalBytes !== undefined) {
      try {
        const statfs = fs.statfsSync(targetDir)
        const free = Number(statfs.bavail) * Number(statfs.bsize)
        const remaining = Math.max(0, totalBytes - resumeFrom)
        if (Number.isFinite(free) && free < remaining + 50 * 1024 * 1024) {
          try {
            await response.body?.cancel()
          } catch {
            // ignore
          }
          fail('DISK_FULL', '目标磁盘空间不足')
          return
        }
      } catch {
        // statfs 不可用时跳过
      }
    }

    downloadedBytes = resumeFrom
    if (resumeFrom > 0 && fs.existsSync(partPath)) {
      // 续传无法复用已有哈希状态，最终校验仅校验最终写入内容：续传时通过读取整文件重新计算
      hash = null
    } else {
      hash = crypto.createHash('sha256')
    }
    writeDownloadMeta(id, {
      url: req.url,
      targetPath: resolvedTarget,
      fileName: path.basename(resolvedTarget),
      supportsRange,
      totalBytes,
      contentType,
      etag,
      lastModified,
      createdAt: existingMeta && existingMeta.createdAt ? existingMeta.createdAt : nowIso(),
    })

    const writeStream = fs.createWriteStream(partPath, { flags: resumeFrom > 0 ? 'a' : 'w', mode: 0o600 })
    let writeError = null
    writeStream.on('error', (error) => {
      writeError = error
      controller.abort()
    })

    safeEmitDownload(sender, { id, downloadedBytes, totalBytes, status: 'downloading', supportsRange, contentType })
    const reader = response.body.getReader()
    let lastTickAt = Date.now()
    let lastTickBytes = downloadedBytes
    let speed = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const buf = Buffer.from(value)
      downloadedBytes += buf.length
      if (hash) hash.update(buf)
      if (!writeStream.write(buf)) {
        await new Promise((resolve) => writeStream.once('drain', resolve))
      }
      const now = Date.now()
      if (now - lastEmitAt >= 250) {
        lastEmitAt = now
        const elapsed = (now - lastTickAt) / 1000
        if (elapsed >= 0.5) {
          speed = (downloadedBytes - lastTickBytes) / elapsed
          lastTickAt = now
          lastTickBytes = downloadedBytes
        }
        safeEmitDownload(sender, {
          id,
          downloadedBytes,
          totalBytes,
          speed,
          etaSeconds: totalBytes && speed > 0 ? Math.max(0, (totalBytes - downloadedBytes) / speed) : undefined,
          status: 'downloading',
          supportsRange,
          contentType,
        })
      }
    }
    await new Promise((resolve, reject) => {
      writeStream.end(() => resolve())
      writeStream.once('error', reject)
    })
    if (writeError) throw writeError

    if (totalBytes !== undefined && downloadedBytes < totalBytes) {
      fail('NETWORK_ERROR', `下载不完整（${downloadedBytes}/${totalBytes}）`)
      return
    }

    let checksum
    if (hash) checksum = hash.digest('hex')
    else {
      // 续传任务：重新计算整文件 SHA-256
      try {
        checksum = await new Promise((resolve, reject) => {
          const h = crypto.createHash('sha256')
          const rs = fs.createReadStream(partPath)
          rs.on('data', (chunk) => h.update(chunk))
          rs.on('end', () => resolve(h.digest('hex')))
          rs.on('error', reject)
        })
      } catch {
        checksum = undefined
      }
    }

    ensureDir(path.dirname(resolvedTarget))
    try {
      fs.renameSync(partPath, resolvedTarget)
    } catch (error) {
      if (error && error.code === 'EXDEV') {
        fs.copyFileSync(partPath, resolvedTarget)
        safeUnlink(partPath)
      } else {
        throw error
      }
    }
    safeUnlink(metaPathFor(id))
    cleanupOnFinish = false
    safeEmitDownload(sender, {
      id,
      downloadedBytes,
      totalBytes: totalBytes ?? downloadedBytes,
      status: 'success',
      path: resolvedTarget,
      checksum,
      supportsRange,
      contentType,
    })
  } catch (error) {
    if (job.stopReason === 'pause') {
      safeEmitDownload(sender, { id, downloadedBytes, totalBytes, status: 'paused', errorMessage: '已暂停' })
      cleanupOnFinish = false
    } else if (job.stopReason === 'cancel') {
      safeUnlink(partPath, metaPathFor(id))
      safeEmitDownload(sender, { id, downloadedBytes, totalBytes, status: 'canceled', errorCode: 'CANCELLED', errorMessage: '已取消' })
      cleanupOnFinish = false
    } else if (error && error.name === 'AbortError') {
      if (job.stopReason === 'pause') {
        safeEmitDownload(sender, { id, downloadedBytes, totalBytes, status: 'paused', errorMessage: '已暂停' })
        cleanupOnFinish = false
      } else if (job.stopReason === 'cancel') {
        safeUnlink(partPath, metaPathFor(id))
        safeEmitDownload(sender, { id, downloadedBytes, totalBytes, status: 'canceled', errorCode: 'CANCELLED', errorMessage: '已取消' })
        cleanupOnFinish = false
      } else {
        fail('NETWORK_ERROR', '下载被中断')
      }
    } else if (error && error.errorCode) {
      fail(error.errorCode, error.message)
    } else {
      const code = error && (error.code === 'ENOSPC' ? 'DISK_FULL' : error.code === 'EACCES' || error.code === 'EPERM' ? 'PERMISSION_DENIED' : 'NETWORK_ERROR')
      fail(code, error && error.message ? error.message : String(error))
    }
    if (cleanupOnFinish && job.stopReason !== 'pause' && job.stopReason !== 'cancel') {
      // 失败（非暂停/取消）保留分片以便网络恢复后续传；仅清理过期的 meta 由下次任务覆盖
    }
  } finally {
    activeDownloads.delete(id)
    if (req.resume === undefined && job.stopReason === '' && cleanupOnFinish === false) {
      // success path handled already
    }
    void startedAt
    void secrets
  }
}

function registerDownloadIpc() {
  ipcMain.handle('download:start', async (event, req = {}) => {
    if (!req || !req.id || !req.url || !req.targetPath) throw new Error('下载参数不完整')
    if (activeDownloads.has(req.id)) throw new Error('该下载任务已在进行')
    // 不等待完整下载，立即返回；进度通过 download:progress 事件上报
    runDownload(req, event.sender).catch((error) => {
      safeEmitDownload(event.sender, { id: req.id, downloadedBytes: 0, status: 'failed', errorCode: 'UNKNOWN', errorMessage: error && error.message ? error.message : String(error) })
    })
    return true
  })
  ipcMain.handle('download:pause', (_event, id) => {
    const job = activeDownloads.get(id)
    if (!job) return false
    job.stopReason = 'pause'
    job.controller.abort()
    return true
  })
  ipcMain.handle('download:resume', (_event, id) => {
    return activeDownloads.has(id)
  })
  ipcMain.handle('download:cancel', (_event, id) => {
    const job = activeDownloads.get(id)
    if (job) {
      job.stopReason = 'cancel'
      job.controller.abort()
      return true
    }
    // 没有活动任务时清理临时分片
    safeUnlink(partPathFor(id), metaPathFor(id))
    return true
  })
}

/* ============================== OAuth（桌面端可用时） ============================== */
async function handleOAuthExchange(_event, params = {}) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(params.code || ''),
    client_id: String(params.clientId || ''),
    client_secret: String(params.clientSecret || ''),
    redirect_uri: String(params.redirectUri || ''),
  })
  const response = await fetch(`https://gitee.com/oauth/token?${body.toString()}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': `GiteeMate/${APP_VERSION}`,
    },
    body: body.toString(),
  })
  const text = await response.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`OAuth 响应无法解析（HTTP ${response.status}）`)
  }
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `OAuth 授权失败（HTTP ${response.status}）`)
  }
  return data
}

/* ============================== 应用入口 ============================== */
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(() => {
    ensureTmpDirs()
    applyApplicationMenu('zh-CN')
    registerThemeIpc()
    registerFileIpc()
    registerGitIpc()
    registerSshIpc()
    registerDownloadIpc()
    ipcMain.handle('oauth:exchange', handleOAuthExchange)
    createWindow()
    createTray()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
      else showMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    isQuitting = true
    if (tray) {
      tray.destroy()
      tray = null
    }
    for (const job of activeDownloads.values()) {
      try {
        job.stopReason = 'cancel'
        job.controller.abort()
      } catch {
        // ignore
      }
    }
    for (const entry of activeProcesses.values()) {
      try {
        killTree(entry.child)
      } catch {
        // ignore
      }
    }
  })
}

process.on('uncaughtException', (error) => {
  console.error('[GiteeMate] uncaught exception:', error)
})
process.on('unhandledRejection', (error) => {
  console.error('[GiteeMate] unhandled rejection:', error)
})
