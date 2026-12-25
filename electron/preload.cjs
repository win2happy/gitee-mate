const { contextBridge, ipcRenderer } = require('electron')

function subscribe(channel, listener) {
  const wrapped = (_event, payload) => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

contextBridge.exposeInMainWorld('giteeMateDesktop', {
  isDesktop: true,
  getTmpDir: () => ipcRenderer.invoke('app:getTmpDir'),
  getDownloadsDir: () => ipcRenderer.invoke('app:getDownloadsDir'),
  getSystemInfo: () => ipcRenderer.invoke('app:getSystemInfo'),
  setTheme: (mode) => ipcRenderer.send('app:setTheme', mode),
  setLocale: (locale) => ipcRenderer.send('app:setLocale', locale),

  secureGet: (key) => ipcRenderer.invoke('secure:get', key),
  secureSet: (key, value) => ipcRenderer.invoke('secure:set', key, value),
  secureDelete: (key) => ipcRenderer.invoke('secure:delete', key),
  secureClear: () => ipcRenderer.invoke('secure:clear'),

  chooseDirectory: (options) => ipcRenderer.invoke('fs:chooseDirectory', options || {}),
  chooseFile: (options) => ipcRenderer.invoke('fs:chooseFile', options || {}),
  chooseSavePath: (options) => ipcRenderer.invoke('fs:chooseSavePath', options || {}),
  pathExists: (targetPath) => ipcRenderer.invoke('fs:pathExists', targetPath),
  isDirectoryEmpty: (targetPath) => ipcRenderer.invoke('fs:isDirectoryEmpty', targetPath),
  ensureDir: (targetPath) => ipcRenderer.invoke('fs:ensureDir', targetPath),
  readTextFile: (targetPath, maxBytes) => ipcRenderer.invoke('fs:readTextFile', { path: targetPath, maxBytes }),
  readFilePreview: (targetPath, maxBytes) => ipcRenderer.invoke('fs:readFilePreview', { path: targetPath, maxBytes }),
  openPath: (targetPath) => ipcRenderer.invoke('fs:openPath', targetPath),
  showItemInFolder: (targetPath) => ipcRenderer.invoke('fs:showItemInFolder', targetPath),
  saveTextFile: (defaultName, content) => ipcRenderer.invoke('fs:saveTextFile', { defaultName, content }),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  checkGit: (gitPath) => ipcRenderer.invoke('git:check', { gitPath }),
  gitRun: (op, params) => ipcRenderer.invoke('git:run', { op, params: params || {} }),
  gitCancel: (taskId) => ipcRenderer.invoke('git:cancel', { taskId }),
  onGitProgress: (listener) => subscribe('git:progress', listener),
  onGitLog: (listener) => subscribe('git:log', listener),

  sshTestKey: (params) => ipcRenderer.invoke('ssh:testKey', params || {}),
  sshScanHost: (host) => ipcRenderer.invoke('ssh:scanHost', host || 'gitee.com'),

  downloadStart: (request) => ipcRenderer.invoke('download:start', request),
  downloadPause: (id) => ipcRenderer.invoke('download:pause', id),
  downloadResume: (id) => ipcRenderer.invoke('download:resume', id),
  downloadCancel: (id) => ipcRenderer.invoke('download:cancel', id),
  onDownloadProgress: (listener) => subscribe('download:progress', listener),

  showNotification: (payload) => ipcRenderer.invoke('app:notificationShow', payload || {}),
  onNotificationClick: (listener) => subscribe('app:notification-clicked', listener),

  oauthExchange: (params) => ipcRenderer.invoke('oauth:exchange', params || {}),
})
