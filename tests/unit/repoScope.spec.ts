import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { REPO_SCOPE_STORAGE_KEY, useRepoScopeStore } from '@/stores/repoScope'

describe('repoScope 共享仓库选择', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('按账号隔离保存，并持久化到 localStorage', () => {
    const store = useRepoScopeStore()
    store.select('acc_a', 'acme/acme-web')
    store.select('acc_b', 'alice/personal-app')
    expect(store.selected('acc_a')).toBe('acme/acme-web')
    expect(store.selected('acc_b')).toBe('alice/personal-app')
    expect(JSON.parse(localStorage.getItem(REPO_SCOPE_STORAGE_KEY) || '{}')).toEqual({
      acc_a: 'acme/acme-web',
      acc_b: 'alice/personal-app',
    })

    // 重新创建 store（模拟刷新）后仍能读取记忆
    setActivePinia(createPinia())
    const reloaded = useRepoScopeStore()
    expect(reloaded.selected('acc_a')).toBe('acme/acme-web')
    expect(reloaded.selected('acc_b')).toBe('alice/personal-app')
  })

  it('清空只影响当前账号，不影响其他账号', () => {
    const store = useRepoScopeStore()
    store.select('acc_a', 'acme/acme-web')
    store.select('acc_b', 'alice/personal-app')
    store.clear('acc_a')
    expect(store.selected('acc_a')).toBe('')
    expect(store.selected('acc_b')).toBe('alice/personal-app')
    expect(JSON.parse(localStorage.getItem(REPO_SCOPE_STORAGE_KEY) || '{}')).toEqual({
      acc_b: 'alice/personal-app',
    })
  })

  it('空账号与空白仓库名不写入', () => {
    const store = useRepoScopeStore()
    store.select('', 'acme/acme-web')
    expect(localStorage.getItem(REPO_SCOPE_STORAGE_KEY)).toBeNull()
    store.select('acc_a', '   ')
    expect(store.selected('acc_a')).toBe('')
    expect(JSON.parse(localStorage.getItem(REPO_SCOPE_STORAGE_KEY) || '{}')).toEqual({})
  })
})
