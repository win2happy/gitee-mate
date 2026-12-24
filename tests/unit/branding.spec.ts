import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8')
const exists = (rel: string) => existsSync(resolve(root, rel))

describe('统一品牌图标', () => {
  it('Web / 界面 Logo 使用统一的 GiteeMate 图标资源', () => {
    expect(exists('src/assets/logo.png')).toBe(true)
    expect(exists('public/favicon.ico')).toBe(true)
    expect(exists('public/favicon.png')).toBe(true)
    expect(read('index.html')).toContain('./favicon.ico')
    for (const file of ['src/components/layout/AppLayout.vue', 'src/views/DashboardView.vue', 'src/views/SettingsView.vue']) {
      const source = read(file)
      expect(source).toContain("from '@/assets/logo.png'")
      expect(source).toMatch(/<img class="gm-brand-logo"[^>]*:src="brandLogo"/)
      expect(source).not.toContain('<span class="gm-brand-logo">')
    }
  })

  it('Electron 窗口、任务栏、托盘与构建安装包均配置自定义图标', () => {
    const main = read('electron/main.cjs')
    expect(main).toContain("require('electron')")
    expect(main).toContain('Tray')
    expect(main).toContain('icon: APP_ICON')
    expect(main).toContain('new Tray(TRAY_ICON)')
    expect(main).toContain("path.join(ASSETS_DIR, 'icon.ico')")
    expect(main).toContain("path.join(ASSETS_DIR, 'tray.ico')")
    for (const file of ['electron/assets/icon.ico', 'electron/assets/icon.png', 'electron/assets/tray.ico', 'electron/assets/tray.png', 'build/icon.ico']) {
      expect(exists(file)).toBe(true)
    }
    const ico = readFileSync(resolve(root, 'build/icon.ico'))
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(7)
    const pkg = JSON.parse(read('package.json'))
    expect(pkg.build.win.icon).toBe('build/icon.ico')
    expect(pkg.build.nsis.installerIcon).toBe('build/icon.ico')
    expect(pkg.build.nsis.uninstallerIcon).toBe('build/icon.ico')
    expect(pkg.build.nsis.installerHeaderIcon).toBe('build/icon.ico')
  })

  it('Android 使用自定义启动图标（legacy / round / adaptive），不再使用系统默认图标', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml')
    expect(manifest).toContain('android:icon="@mipmap/ic_launcher"')
    expect(manifest).toContain('android:roundIcon="@mipmap/ic_launcher_round"')
    expect(manifest).not.toContain('sym_def_app_icon')
    for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      expect(exists(`android/app/src/main/res/mipmap-${density}/ic_launcher.png`)).toBe(true)
      expect(exists(`android/app/src/main/res/mipmap-${density}/ic_launcher_round.png`)).toBe(true)
      expect(exists(`android/app/src/main/res/mipmap-${density}/ic_launcher_foreground.png`)).toBe(true)
    }
    expect(exists('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml')).toBe(true)
    expect(exists('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml')).toBe(true)
    expect(read('android/app/src/main/res/values/colors.xml')).toContain('#C71D23')
  })
})
