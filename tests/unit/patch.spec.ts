import { describe, expect, it } from 'vitest'
import { parsePatchHunks } from '@/shared/patch'

describe('前端 diff hunk 解析', () => {
  it('按文件拆分 hunk，解析行号与新增/删除行', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      '-const a = 1',
      '+const a = 2',
      ' const b = 3',
      '@@ -10 +10 @@',
      '-old',
      '+new',
      'diff --git a/新文件.txt b/新文件.txt',
      '--- /dev/null',
      '+++ b/新文件.txt',
      '@@ -0,0 +1 @@',
      '+hello',
      '',
    ].join('\n')
    const hunks = parsePatchHunks(patch)
    expect(hunks).toHaveLength(3)
    expect(hunks[0]).toMatchObject({ file: 'src/a.ts', hunkIndex: 0, header: '@@ -1,2 +1,2 @@' })
    expect(hunks[0].lines[0]).toEqual({ type: 'del', oldNo: '1', newNo: '', text: 'const a = 1' })
    expect(hunks[0].lines[1]).toEqual({ type: 'add', oldNo: '', newNo: '1', text: 'const a = 2' })
    expect(hunks[0].lines[2]).toEqual({ type: 'context', oldNo: '2', newNo: '2', text: 'const b = 3' })
    expect(hunks[1]).toMatchObject({ file: 'src/a.ts', hunkIndex: 1 })
    expect(hunks[2]).toMatchObject({ file: '新文件.txt', hunkIndex: 0 })
    expect(hunks[2].lines[0]).toEqual({ type: 'add', oldNo: '', newNo: '1', text: 'hello' })
    expect(parsePatchHunks('')).toEqual([])
  })

  it('支持 git 引号路径与重命名文件', () => {
    const patch = [
      'diff --git "a/docs/\\344\\270\\255\\346\\226\\207.md" "b/docs/\\344\\270\\255\\346\\226\\207.md"',
      '--- "a/docs/\\344\\270\\255\\346\\226\\207.md"',
      '+++ "b/docs/\\344\\270\\255\\346\\226\\207.md"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      '',
    ].join('\n')
    expect(parsePatchHunks(patch)[0]).toMatchObject({ file: 'docs/中文.md', hunkIndex: 0 })
  })
})
