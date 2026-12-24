import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8')

describe('版本号单一来源 version.json', () => {
  it('version.json 为合法 semver 且 Vite 注入的 __APP_VERSION__ 与其一致', () => {
    const version = String(JSON.parse(read('version.json')).version ?? '').trim()
    expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
    expect(__APP_VERSION__).toBe(version)
  })

  it('package.json 与 package-lock.json 的版本号已由 version.json 同步', () => {
    const version = JSON.parse(read('version.json')).version
    const pkg = JSON.parse(read('package.json'))
    const lock = JSON.parse(read('package-lock.json'))
    expect(pkg.version).toBe(version)
    expect(lock.version).toBe(version)
    expect(lock.packages[''].version).toBe(version)
  })

  it('Android 构建脚本从 version.json 读取 versionName 并自动推导 versionCode', () => {
    const gradle = read('android/app/build.gradle')
    expect(gradle).toContain('version.json')
    expect(gradle).toContain('versionName = appVersionName')
    expect(gradle).toContain('versionCode = appVersionCode')
    expect(gradle).not.toMatch(/versionName\s*=\s*["']\d+\.\d+\.\d+/)
    expect(gradle).not.toMatch(/versionCode\s*=\s*\d+\s*$/m)
    // Groovy DSL 中应使用 minifyEnabled false（isMinifyEnabled 仅适用于 Kotlin DSL）
    expect(gradle).not.toMatch(/isMinifyEnabled\s*=/)
    expect(gradle).toContain('minifyEnabled false')
  })

  it('前端 User-Agent 与 Electron 主进程均从版本来源获取，不再硬编码版本号', () => {
    expect(read('src/api/client.ts')).toContain('GiteeMate/${__APP_VERSION__}')
    expect(read('electron/main.cjs')).toContain("path.join(PROJECT_ROOT, 'version.json')")
    expect(read('electron/main.cjs')).not.toContain('GiteeMate/0.1.0')
  })
})
