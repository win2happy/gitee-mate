import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { usePageTabsStore } from '@/stores/pageTabs'
import { defaultSettings } from '@/stores/settings'

describe('多标签页状态', () => {
  it('默认设置为单标签页模式', () => {
    expect(defaultSettings().multiTab).toBe(false)
  })

  it('同一路由路径复用标签页并更新当前地址，不同路径新增标签页', () => {
    setActivePinia(createPinia())
    const store = usePageTabsStore()
    store.open({ key: '/repos', fullPath: '/repos', titleKey: 'nav.repos' })
    store.open({ key: '/repos/acme/web', fullPath: '/repos/acme/web?tab=code', title: 'acme/web' })
    expect(store.tabs).toHaveLength(2)
    expect(store.activeKey).toBe('/repos/acme/web')

    // 同一仓库切换内部页签/文件时只更新地址，不新增标签
    store.open({ key: '/repos/acme/web', fullPath: '/repos/acme/web?tab=issues', title: 'acme/web' })
    expect(store.tabs).toHaveLength(2)
    expect(store.tabs[1].fullPath).toBe('/repos/acme/web?tab=issues')

    // 切回已有标签
    const target = store.activate('/repos')
    expect(target).toBe('/repos')
    expect(store.activeKey).toBe('/repos')
  })

  it('关闭当前标签后跳到相邻标签，只剩一个标签时不允许关闭', () => {
    setActivePinia(createPinia())
    const store = usePageTabsStore()
    store.open({ key: '/', fullPath: '/', titleKey: 'nav.dashboard' })
    store.open({ key: '/repos', fullPath: '/repos', titleKey: 'nav.repos' })
    store.open({ key: '/help', fullPath: '/help', titleKey: 'nav.help' })
    store.activate('/repos')

    expect(store.close('/help')).toBeNull() // 关闭非当前标签不跳转
    expect(store.tabs.map((tab) => tab.key)).toEqual(['/', '/repos'])

    expect(store.close('/repos')).toBe('/')
    expect(store.activeKey).toBe('/')
    expect(store.tabs.map((tab) => tab.key)).toEqual(['/'])

    expect(store.close('/')).toBeNull()
    expect(store.tabs).toHaveLength(1)
  })

  it('关闭最后一个当前标签后回到相邻标签，重置清空全部标签', () => {
    setActivePinia(createPinia())
    const store = usePageTabsStore()
    store.open({ key: '/repos', fullPath: '/repos' })
    store.open({ key: '/settings', fullPath: '/settings?tab=general' })
    expect(store.close('/settings')).toBe('/repos')
    expect(store.tabs).toHaveLength(1)
    store.reset()
    expect(store.tabs).toEqual([])
    expect(store.activeKey).toBe('')
  })
})
