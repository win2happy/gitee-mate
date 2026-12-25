import { defineStore } from 'pinia'

export interface PageTab {
  /** 标签页身份：按路由路径归并（同一仓库/页面只保留一个标签页，内部查询参数更新到同一标签页） */
  key: string
  fullPath: string
  titleKey?: string
  title?: string
}

export const usePageTabsStore = defineStore('pageTabs', {
  state: () => ({
    tabs: [] as PageTab[],
    activeKey: '',
  }),
  actions: {
    reset() {
      this.tabs = []
      this.activeKey = ''
    },
    /** 打开或激活标签页；同一路由路径只更新其当前地址与标题 */
    open(tab: PageTab) {
      const existing = this.tabs.find((item) => item.key === tab.key)
      if (existing) {
        existing.fullPath = tab.fullPath
        existing.title = tab.title
        existing.titleKey = tab.titleKey
      } else {
        this.tabs.push({ ...tab })
      }
      this.activeKey = tab.key
    },
    activate(key: string): string | null {
      const tab = this.tabs.find((item) => item.key === key)
      if (!tab) return null
      this.activeKey = key
      return tab.fullPath
    },
    /** 关闭标签页；关闭的是当前标签页时返回下一个应跳转的地址 */
    close(key: string): string | null {
      if (this.tabs.length <= 1) return null
      const index = this.tabs.findIndex((item) => item.key === key)
      if (index < 0) return null
      const wasActive = this.activeKey === key
      this.tabs.splice(index, 1)
      if (!wasActive) return null
      const next = this.tabs[Math.min(index, this.tabs.length - 1)]
      this.activeKey = next.key
      return next.fullPath
    },
  },
})
