import { describe, expect, it } from 'vitest'
import { mapRepo, mapUser } from '@/api/mappers'

describe('mapRepo 仓库路径映射', () => {
  it('企业仓库以 namespace.path 作为 owner、path 作为 name，不使用 owner.login 与显示名', () => {
    const repo = mapRepo({
      id: 1,
      name: 'guixiaodian',
      path: 'guixiaodian',
      human_name: 'GZAOXUN/guixiaodian',
      full_name: 'gzaoxun/guixiaodian',
      owner: { id: 9, login: 'shunjl', name: '顺检', type: 'Organization' },
      namespace: { id: 9, type: 'enterprise', path: 'gzaoxun', name: '贵州顺检' },
    })
    expect(repo.fullName).toBe('gzaoxun/guixiaodian')
    expect(repo.owner).toBe('gzaoxun')
    expect(repo.name).toBe('guixiaodian')
  })

  it('仓库显示名与路径不同时以 path 作为 name', () => {
    const repo = mapRepo({
      id: 2,
      name: '桂小点',
      path: 'guixiaodian',
      full_name: 'alice/guixiaodian',
      owner: { login: 'alice' },
      namespace: { path: 'alice', type: 'personal' },
    })
    expect(repo.owner).toBe('alice')
    expect(repo.name).toBe('guixiaodian')
    expect(repo.fullName).toBe('alice/guixiaodian')
  })

  it('缺少 namespace/path 时从 full_name 解析 owner 与 name', () => {
    const repo = mapRepo({ id: 3, name: '演示项目', full_name: 'acme/demo' })
    expect(repo.owner).toBe('acme')
    expect(repo.name).toBe('demo')
    expect(repo.fullName).toBe('acme/demo')
    expect(repo.sshUrl).toBe('git@gitee.com:acme/demo.git')
  })
})

describe('mapUser 头像地址规范化', () => {
  it('企业默认头像相对地址转为 https://gitee.com/assets/no_portrait.png，避免桌面端解析成本地文件', () => {
    expect(mapUser({ login: 'gzaoxun', avatar_url: 'assets/no_portrait.png#GZAOXUN-gzaoxun' }).avatarUrl).toBe('https://gitee.com/assets/no_portrait.png')
    expect(mapUser({ login: 'gzaoxun', avatar_url: 'no_portrait.png#GZAOXUN-gzaoxun' }).avatarUrl).toBe('https://gitee.com/assets/no_portrait.png')
    expect(mapUser({ login: 'alice', avatar_url: 'https://gitee.com/avatars/1.png' }).avatarUrl).toBe('https://gitee.com/avatars/1.png')
  })
})
