import { describe, expect, it } from 'vitest'
import { fileMatchScore, rankFileMatches } from '@/shared/fileSearch'

describe('文件名搜索排序', () => {
  it('按完全匹配、前缀、文件名包含、路径包含、未命中分级', () => {
    expect(fileMatchScore('index.html', 'docs/index.html', 'index.html')).toBe(0)
    expect(fileMatchScore('index.html', 'docs/index.html', 'INDE')).toBe(1)
    expect(fileMatchScore('readme.md', 'docs/readme.md', 'me.m')).toBe(2)
    expect(fileMatchScore('app.ts', 'src/app/index.ts', 'src/app')).toBe(3)
    expect(fileMatchScore('app.ts', 'src/app.ts', 'zzz')).toBe(-1)
    expect(fileMatchScore('app.ts', 'src/app.ts', '   ')).toBe(-1)
  })

  it('优先返回文件名命中项，限制数量并保持稳定', () => {
    const files = [
      { path: 'src/components/app-shell.ts', name: 'app-shell.ts' },
      { path: 'src/app.ts', name: 'app.ts' },
      { path: 'docs/app-guide.md', name: 'app-guide.md' },
      { path: 'src/other.ts', name: 'other.ts' },
    ]
    const result = rankFileMatches(
      files,
      (item) => item.name,
      (item) => item.path,
      'app',
      2,
    ).map((entry) => entry.item.path)
    expect(result).toEqual(['src/app.ts', 'docs/app-guide.md'])
  })

  it('空结果与 limit=0 安全返回', () => {
    const files = [{ path: 'src/app.ts', name: 'app.ts' }]
    expect(rankFileMatches(files, (f) => f.name, (f) => f.path, 'none', 10)).toEqual([])
    expect(rankFileMatches(files, (f) => f.name, (f) => f.path, 'app', 0)).toEqual([])
  })
})
