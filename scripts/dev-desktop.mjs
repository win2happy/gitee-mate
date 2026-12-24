// 桌面端开发启动脚本：先启动 Vite 开发服务器，再拉起 Electron（运行期临时文件位于 tmp/）
import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import electronPath from 'electron'

const root = process.cwd()
mkdirSync(resolve(root, 'tmp'), { recursive: true })

const server = await createServer({ root })
await server.listen()
const address = server.resolvedUrls?.local?.[0] || 'http://localhost:5173/'
console.log(`[GiteeMate] Vite dev server: ${address}`)

const child = spawn(electronPath, ['.'], {
  cwd: root,
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: address.replace(/\/$/, ''),
    ELECTRON_ENABLE_LOGGING: '1',
  },
  stdio: 'inherit',
})

child.on('close', async (code) => {
  await server.close()
  process.exit(code ?? 0)
})
process.on('SIGINT', () => {
  child.kill()
})
