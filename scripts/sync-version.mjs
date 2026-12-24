// 将唯一版本来源 version.json 同步到 package.json 与 package-lock.json（其他位置在构建/运行时直接读取 version.json）
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const versionFile = resolve(root, 'version.json')
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

if (!existsSync(versionFile)) {
  console.error('[GiteeMate] 缺少版本文件 version.json')
  process.exit(1)
}

let version = ''
try {
  version = String(JSON.parse(readFileSync(versionFile, 'utf8')).version ?? '').trim()
} catch (error) {
  console.error(`[GiteeMate] 解析 version.json 失败: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

if (!SEMVER_RE.test(version)) {
  console.error(`[GiteeMate] version.json 中的 version 必须是 semver（如 0.1.0），当前为: "${version}"`)
  process.exit(1)
}

function syncJson(file, mutate) {
  if (!existsSync(file)) return false
  const raw = readFileSync(file, 'utf8')
  let data
  try {
    data = JSON.parse(raw)
  } catch (error) {
    console.error(`[GiteeMate] 解析 ${file} 失败: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  const before = JSON.stringify(data)
  mutate(data)
  const after = JSON.stringify(data)
  if (before === after) return false
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return true
}

const changed = []

if (
  syncJson(resolve(root, 'package.json'), (pkg) => {
    pkg.version = version
  })
) {
  changed.push('package.json')
}

if (
  syncJson(resolve(root, 'package-lock.json'), (lock) => {
    lock.version = version
    if (lock.packages && lock.packages['']) lock.packages[''].version = version
  })
) {
  changed.push('package-lock.json')
}

if (changed.length) {
  console.log(`[GiteeMate] 已从 version.json 同步版本号 ${version} 到 ${changed.join('、')}`)
} else {
  console.log(`[GiteeMate] 版本号 ${version} 已同步（version.json 为唯一来源）`)
}
