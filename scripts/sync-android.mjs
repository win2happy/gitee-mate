// 将 Web 构建产物同步到 Android WebView 壳的 assets/www 目录（生成物不提交到 git）
import { existsSync, mkdirSync, rmSync, cpSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const dist = resolve(root, 'dist')
const target = resolve(root, 'android/app/src/main/assets/www')

if (!existsSync(dist)) {
  console.error('[GiteeMate] dist/ 不存在，请先执行 npm run build')
  process.exit(1)
}
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
cpSync(dist, target, { recursive: true })
console.log(`[GiteeMate] 已同步 Web 构建产物到 ${target}`)
