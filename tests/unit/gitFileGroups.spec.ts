import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { GIT_FILE_GROUPS_STORAGE_KEY, useGitFileGroupsStore } from '@/stores/gitFileGroups'
import { resolveLocalRepoFile } from '@/platform/git'

describe('本地仓库变更文件分组', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('新建分组、分配文件并持久化到 localStorage，重新加载后仍保留', () => {
    const store = useGitFileGroupsStore()
    const group = store.addGroup('lr1', ' 本地配置 ')
    expect(group.name).toBe('本地配置')
    store.assignFiles('lr1', ['src/config.ts', 'notes.txt'], group.id)

    expect(store.groupsOf('lr1')).toHaveLength(1)
    expect(store.groupIdOf('lr1', 'src/config.ts')).toBe(group.id)
    expect(store.groupIdOf('lr1', 'other.ts')).toBe('')

    // 模拟应用重启：新的 Pinia 实例从 localStorage 恢复
    setActivePinia(createPinia())
    const reloaded = useGitFileGroupsStore()
    expect(reloaded.groupsOf('lr1').map((g) => g.name)).toEqual(['本地配置'])
    expect(reloaded.groupIdOf('lr1', 'notes.txt')).toBe(group.id)
  })

  it('同名分组复用、空名称拒绝、重命名生效', () => {
    const store = useGitFileGroupsStore()
    const first = store.addGroup('lr1', '本地修改')
    expect(store.addGroup('lr1', '本地修改').id).toBe(first.id)
    expect(() => store.addGroup('lr1', '   ')).toThrow()
    store.renameGroup('lr1', first.id, '暂不提交')
    expect(store.groupsOf('lr1')[0].name).toBe('暂不提交')
  })

  it('删除分组后组内文件回到未分组状态，不影响其他分组', () => {
    const store = useGitFileGroupsStore()
    const a = store.addGroup('lr1', 'A')
    const b = store.addGroup('lr1', 'B')
    store.assignFiles('lr1', ['a.ts', 'b.ts'], a.id)
    store.assignFiles('lr1', ['b.ts'], b.id)
    store.removeGroup('lr1', a.id)

    expect(store.groupsOf('lr1').map((g) => g.id)).toEqual([b.id])
    expect(store.groupIdOf('lr1', 'a.ts')).toBe('')
    expect(store.groupIdOf('lr1', 'b.ts')).toBe(b.id)
  })

  it('移出分组与清空仓库分组', () => {
    const store = useGitFileGroupsStore()
    const group = store.addGroup('lr1', '本地修改')
    store.assignFiles('lr1', ['a.ts'], group.id)
    store.assignFiles('lr1', ['a.ts'], null)
    expect(store.groupIdOf('lr1', 'a.ts')).toBe('')

    store.assignFiles('lr1', ['a.ts'], group.id)
    store.clearRepo('lr1')
    expect(store.groupsOf('lr1')).toEqual([])
    expect(store.groupIdOf('lr1', 'a.ts')).toBe('')
  })

  it('忽略损坏或引用不存在分组的历史存储数据', () => {
    localStorage.setItem(
      GIT_FILE_GROUPS_STORAGE_KEY,
      JSON.stringify({
        lr1: {
          groups: [{ id: 'g1', name: '有效' }, { id: 'g1', name: '重复' }, { id: '', name: '无效' }],
          assignments: { 'a.ts': 'g1', 'b.ts': 'missing', '': 'g1' },
        },
        lr2: { groups: [], assignments: { 'c.ts': 'g1' } },
      }),
    )
    setActivePinia(createPinia())
    const store = useGitFileGroupsStore()
    expect(store.groupsOf('lr1')).toEqual([{ id: 'g1', name: '有效' }])
    expect(store.assignmentsOf('lr1')).toEqual({ 'a.ts': 'g1' })
    expect(store.groupsOf('lr2')).toEqual([])

    localStorage.setItem(GIT_FILE_GROUPS_STORAGE_KEY, '{broken')
    setActivePinia(createPinia())
    expect(useGitFileGroupsStore().repos).toEqual({})
  })
})

describe('本地仓库文件路径拼接', () => {
  it('Windows 仓库路径使用反斜杠拼接并规范化相对路径分隔符', () => {
    expect(resolveLocalRepoFile('C:\\work\\repo', 'src/app.ts')).toBe('C:\\work\\repo\\src\\app.ts')
    expect(resolveLocalRepoFile('C:\\work\\repo\\', '/docs/readme.md')).toBe('C:\\work\\repo\\docs\\readme.md')
  })

  it('POSIX 仓库路径使用正斜杠拼接', () => {
    expect(resolveLocalRepoFile('/home/me/repo', 'src/app.ts')).toBe('/home/me/repo/src/app.ts')
    expect(resolveLocalRepoFile('/home/me/repo/', 'dir/file name.txt')).toBe('/home/me/repo/dir/file name.txt')
  })
})
