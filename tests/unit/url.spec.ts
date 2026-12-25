import { describe, expect, it } from 'vitest'
import { normalizeGiteeAssetUrl } from '@/shared/url'

describe('Gitee 资源地址规范化', () => {
  it('企业默认头像相对路径解析为可访问的绝对地址', () => {
    expect(normalizeGiteeAssetUrl('assets/no_portrait.png#GZAOXUN-gzaoxun')).toBe('https://gitee.com/assets/no_portrait.png')
    expect(normalizeGiteeAssetUrl('no_portrait.png#GZAOXUN-gzaoxun')).toBe('https://gitee.com/assets/no_portrait.png')
    expect(normalizeGiteeAssetUrl('/assets/no_portrait.png')).toBe('https://gitee.com/assets/no_portrait.png')
  })

  it('普通相对路径与协议相对地址补全为 https，绝对地址保持可用', () => {
    expect(normalizeGiteeAssetUrl('/avatars/u/123.png')).toBe('https://gitee.com/avatars/u/123.png')
    expect(normalizeGiteeAssetUrl('avatars/u/123.png?v=1')).toBe('https://gitee.com/avatars/u/123.png?v=1')
    expect(normalizeGiteeAssetUrl('//cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png')
    expect(normalizeGiteeAssetUrl('http://gitee.com/a.png')).toBe('https://gitee.com/a.png')
    expect(normalizeGiteeAssetUrl('https://gitee.com/a.png')).toBe('https://gitee.com/a.png')
    expect(normalizeGiteeAssetUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
    expect(normalizeGiteeAssetUrl('')).toBeUndefined()
    expect(normalizeGiteeAssetUrl(undefined)).toBeUndefined()
  })
})
