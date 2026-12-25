import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { parseStatusPorcelain, parseBranchRefs, parseCommitLog, parseStashList, parseStashFiles, parseIgnoredFiles, parseBlamePorcelain, parseTagRefs, parseRemoteBranches, splitUnifiedDiff } = require('../../electron/lib/parse.cjs')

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

describe('git stash list 解析', () => {
  it('解析多条储藏的引用、提交、时间与说明，并过滤非法引用', () => {
    const raw = [
      ['stash@{0}', 'aaaa1111', '2026-12-25T10:00:00+08:00', 'On master: 本地临时修改'].join('\x1f'),
      ['stash@{1}', 'bbbb2222', '2026-12-24T09:30:00+08:00', 'WIP on master: 1234567 feat: demo'].join('\x1f'),
      ['not-a-stash', 'cccc3333', '2026-12-23T00:00:00+08:00', 'ignored'].join('\x1f'),
      '',
    ].join('\n')
    const stashes = parseStashList(raw)
    expect(stashes).toHaveLength(2)
    expect(stashes[0]).toEqual({
      ref: 'stash@{0}',
      sha: 'aaaa1111',
      date: '2026-12-25T10:00:00+08:00',
      message: 'On master: 本地临时修改',
    })
    expect(stashes[1]).toMatchObject({ ref: 'stash@{1}', sha: 'bbbb2222', message: 'WIP on master: 1234567 feat: demo' })
    expect(parseStashList('')).toEqual([])
  })
})

describe('git stash show --name-status 解析', () => {
  it('解析修改、新增与重命名文件，忽略空行', () => {
    const raw = ['M\ttracked.txt', 'A\tuntracked.txt', 'R100\told.txt\tnew.txt', 'D\tdeleted.txt', ''].join('\n')
    expect(parseStashFiles(raw)).toEqual([
      { status: 'M', path: 'tracked.txt' },
      { status: 'A', path: 'untracked.txt' },
      { status: 'R100', path: 'new.txt', origPath: 'old.txt' },
      { status: 'D', path: 'deleted.txt' },
    ])
    expect(parseStashFiles('')).toEqual([])
  })
})

describe('git status --ignored 解析', () => {
  it('只提取被忽略的条目', () => {
    const raw = [' M a.txt', '!! build/', '?? b.txt', '!! dist/app.js', ''].join('\u0000')
    expect(parseIgnoredFiles(raw)).toEqual(['build/', 'dist/app.js'])
    expect(parseIgnoredFiles('')).toEqual([])
  })
})

describe('git blame --line-porcelain 解析', () => {
  it('解析每行的提交、作者、时间、摘要与内容并支持行数上限', () => {
    const sha = 'a'.repeat(40)
    const raw = [
      `${sha} 1 1 2`,
      'author Alice',
      'author-time 1700000000',
      'summary feat: init',
      'filename a.txt',
      '\tline one',
      `${sha} 2 2`,
      'author Bob',
      'author-time 1700000100',
      'summary fix: two',
      '\tline two',
      '0000000000000000000000000000000000000000 3 3 1',
      'author Not Committed Yet',
      'author-time 1700000200',
      'summary',
      '\tlocal edit',
      '',
    ].join('\n')
    const all = parseBlamePorcelain(raw)
    expect(all.truncated).toBe(false)
    expect(all.lines).toHaveLength(3)
    expect(all.lines[0]).toEqual({ sha, line: 1, author: 'Alice', time: 1700000000, summary: 'feat: init', content: 'line one' })
    expect(all.lines[1]).toMatchObject({ author: 'Bob', content: 'line two' })
    expect(all.lines[2]).toMatchObject({ sha: '0'.repeat(40), content: 'local edit' })
    const limited = parseBlamePorcelain(raw, 1)
    expect(limited.lines).toHaveLength(1)
    expect(limited.truncated).toBe(true)
  })
})

describe('git for-each-ref 标签与远程分支解析', () => {
  it('解析轻量标签与附注标签（附注标签取剥离后的提交 SHA）', () => {
    const raw = [
      ['v1.0.0', 'aaaa', '', '2026-12-01T10:00:00+08:00', 'release 1.0'].join('\x1f'),
      ['v1.1.0', 'tagobj', 'bbbb', '2026-12-20T10:00:00+08:00', 'release 1.1 annotated'].join('\x1f'),
      '',
    ].join('\n')
    const tags = parseTagRefs(raw)
    expect(tags).toHaveLength(2)
    expect(tags[0]).toEqual({ name: 'v1.0.0', sha: 'aaaa', date: '2026-12-01T10:00:00+08:00', subject: 'release 1.0', annotated: false })
    expect(tags[1]).toMatchObject({ name: 'v1.1.0', sha: 'bbbb', annotated: true })
  })

  it('解析远程分支、过滤 HEAD，并推导本地分支名', () => {
    const raw = [
      ['origin/HEAD', 'aaaa', 'init'].join('\x1f'),
      ['origin/main', 'aaaa', 'init'].join('\x1f'),
      ['origin/feature/x', 'bbbb', 'feature'].join('\x1f'),
      '',
    ].join('\n')
    const branches = parseRemoteBranches(raw)
    expect(branches).toEqual([
      { name: 'origin/main', sha: 'aaaa', subject: 'init', localName: 'main' },
      { name: 'origin/feature/x', sha: 'bbbb', subject: 'feature', localName: 'feature/x' },
    ])
  })
})

describe('统一 diff 拆分（按文件与 hunk）', () => {
  it('拆分多文件多 hunk 并保留完整文件头', () => {
    const patch = [
      'diff --git a/a.txt b/a.txt',
      'index 111..222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      '@@ -3,2 +3,2 @@',
      '-x',
      '+y',
      ' context',
      'diff --git a/b.txt b/b.txt',
      '--- a/b.txt',
      '+++ b/b.txt',
      '@@ -1 +1 @@',
      '-1',
      '+2',
      '',
    ].join('\n')
    const sections = splitUnifiedDiff(patch)
    expect(sections).toHaveLength(2)
    expect(sections[0].header).toContain('diff --git a/a.txt b/a.txt')
    expect(sections[0].header).toContain('+++ b/a.txt')
    expect(sections[0].hunks).toHaveLength(2)
    expect(sections[0].hunks[1]).toBe('@@ -3,2 +3,2 @@\n-x\n+y\n context')
    expect(sections[1].hunks).toEqual(['@@ -1 +1 @@\n-1\n+2'])
    expect(splitUnifiedDiff('')).toEqual([])
  })
})
