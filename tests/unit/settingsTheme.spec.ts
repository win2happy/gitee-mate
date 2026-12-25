import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSettingsStore } from '@/stores/settings'

describe('桌面端主题同步', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    document.documentElement.className = ''
    document.documentElement.removeAttribute('data-theme')
  })

  afterEach(() => {
    delete (window as unknown as { giteeMateDesktop?: unknown }).giteeMateDesktop
    document.documentElement.className = ''
    document.documentElement.removeAttribute('lang')
  })

  it('应用外观时把当前主题模式同步给桌面桥，并切换文档主题', () => {
    const setTheme = vi.fn()
    ;(window as unknown as { giteeMateDesktop?: unknown }).giteeMateDesktop = { isDesktop: true, setTheme }
    const store = useSettingsStore()
    store.init()
    expect(setTheme).toHaveBeenCalledWith('system')

    store.setTheme('dark')
    expect(setTheme).toHaveBeenLastCalledWith('dark')
    expect(store.effectiveTheme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    store.setTheme('light')
    expect(setTheme).toHaveBeenLastCalledWith('light')
    expect(store.effectiveTheme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('桌面桥缺少 setTheme 时不影响主题切换', () => {
    ;(window as unknown as { giteeMateDesktop?: unknown }).giteeMateDesktop = { isDesktop: true }
    const store = useSettingsStore()
    expect(() => store.init()).not.toThrow()
    expect(() => store.setTheme('dark')).not.toThrow()
    expect(store.effectiveTheme).toBe('dark')
  })

  it('切换到英文时同步桌面原生菜单语言', () => {
    const setLocale = vi.fn()
    ;(window as unknown as { giteeMateDesktop?: unknown }).giteeMateDesktop = { isDesktop: true, setLocale }
    const store = useSettingsStore()
    store.init()
    expect(setLocale).toHaveBeenCalledWith('zh-CN')

    store.setLocale('en-US')
    expect(setLocale).toHaveBeenLastCalledWith('en-US')
    expect(document.documentElement.lang).toBe('en-US')

    store.setLocale('zh-CN')
    expect(setLocale).toHaveBeenLastCalledWith('zh-CN')
    expect(document.documentElement.lang).toBe('zh-CN')
  })
})
