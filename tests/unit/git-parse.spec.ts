import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { parseStatusPorcelain, parseBranchRefs, parseCommitLog } = require('../../electron/lib/parse.cjs')

describe('git status --porcelain=v1 -b -z 解析', () => {
  it('解析分支、上游、领先落后与各类文件状态', () => {
    const raw = [
      '## main...origin/main [ahead 2, behind 1]',
      'M  staged.txt',
      ' M modified.txt',
      '?? new.txt',
      'R  newname.txt',
      'oldname.txt',
      'UU conflict.txt',
      'A  added.txt',
      'MM both.txt',
      '',
    ].join('\u0000')
    const status = parseStatusPorcelain(raw)
    expect(status.branch).toBe('main')
    expect(status.upstream).toBe('origin/main')
    expect(status.ahead).toBe(2)
    expect(status.behind).toBe(1)
    expect(status.detached).toBe(false)
    expect(status.dirty).toBe(true)
    const byPath = Object.fromEntries(status.files.map((f: any) => [f.path, f]))
    expect(byPath['staged.txt']).toMatchObject({ staged: true, unstaged: false, label: 'staged' })
    expect(byPath['modified.txt']).toMatchObject({ staged: false, unstaged: true, label: 'modified' })
    expect(byPath['new.txt']).toMatchObject({ untracked: true, label: 'untracked' })
    expect(byPath['newname.txt']).toMatchObject({ staged: true, origPath: 'oldname.txt' })
    expect(byPath['conflict.txt']).toMatchObject({ conflicted: true, label: 'conflicted' })
    expect(byPath['both.txt']).toMatchObject({ staged: true, unstaged: true, label: 'staged' })
    expect(status.staged).toBe(4)
    expect(status.untracked).toBe(1)
    expect(status.conflicted).toBe(1)
    expect(status.modified).toBe(2)
  })

  it('分支名包含点号且无上游时也能正确解析', () => {
    const status = parseStatusPorcelain('## release/1.0\0')
    expect(status.branch).toBe('release/1.0')
    expect(status.upstream).toBeUndefined()
    expect(status.files).toHaveLength(0)
    expect(status.dirty).toBe(false)
  })

  it('解析分离头指针与已消失的上游', () => {
    expect(parseStatusPorcelain('## HEAD (no branch)\0').detached).toBe(true)
    const gone = parseStatusPorcelain('## feature/x...origin/feature/x [gone]\0')
    expect(gone.branch).toBe('feature/x')
    expect(gone.upstream).toBe('origin/feature/x')
  })
})

describe('git for-each-ref 解析', () => {
  it('标记当前分支并保留上游与主题', () => {
    const raw = ['main\t1111111\torigin/main\tInitial commit', 'feature/x\t2222222\t\tAdd feature'].join('\n')
    const branches = parseBranchRefs(raw, 'feature/x')
    expect(branches).toHaveLength(2)
    expect(branches[0]).toMatchObject({ name: 'main', current: false, commitSha: '1111111', upstream: 'origin/main', subject: 'Initial commit' })
    expect(branches[1]).toMatchObject({ name: 'feature/x', current: true, upstream: undefined })
  })
})

describe('git log 自定义格式解析', () => {
  it('解析多提交、父提交与 refs 装饰', () => {
    const raw = [
      ['aaaa', 'bbbb cccc', 'Alice', 'alice@example.com', '2026-01-02T00:00:00+08:00', 'HEAD -> main, origin/main', 'feat: add feature'].join('\x1f'),
      ['bbbb', '', 'Bob', 'bob@example.com', '2026-01-01T00:00:00+08:00', '', 'Initial commit'].join('\x1f'),
    ].join('\x1e')
    const commits = parseCommitLog(raw)
    expect(commits).toHaveLength(2)
    expect(commits[0]).toMatchObject({
      sha: 'aaaa',
      parents: ['bbbb', 'cccc'],
      authorName: 'Alice',
      authorEmail: 'alice@example.com',
      refs: 'main, origin/main',
      subject: 'feat: add feature',
    })
    expect(commits[1].parents).toEqual([])
    expect(commits[1].refs).toBe('')
  })
})
