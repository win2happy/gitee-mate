/**
 * Git 输出解析纯函数（无 Electron 依赖，可在单元测试中直接引入）
 */

/** 解析 `git status --porcelain=v1 -b -z` 的输出（未脱敏的原始 stdout） */
function parseStatusPorcelain(rawStdout) {
  const tokens = String(rawStdout || '').split('\u0000')
  let branch = ''
  let upstream
  let detached = false
  let ahead = 0
  let behind = 0
  const files = []
  let startIdx = 0
  if (tokens[0] && tokens[0].startsWith('## ')) {
    startIdx = 1
    const header = tokens[0].slice(3)
    if (/^HEAD \(no branch\)/.test(header)) {
      detached = true
    } else {
      const dots = header.indexOf('...')
      let branchPart = dots >= 0 ? header.slice(0, dots) : header
      let rest = dots >= 0 ? header.slice(dots + 3) : ''
      if (dots < 0 && header.includes(' [')) {
        branchPart = header.slice(0, header.indexOf(' ['))
      }
      const bracketIdx = rest.indexOf(' [')
      let upstreamPart = bracketIdx >= 0 ? rest.slice(0, bracketIdx) : rest
      const bracket = bracketIdx >= 0 ? rest.slice(bracketIdx + 2).replace(/\]$/, '') : ''
      if (upstreamPart.endsWith(' [gone]')) upstreamPart = upstreamPart.slice(0, -7)
      branch = branchPart.trim()
      upstream = upstreamPart.trim() || undefined
      if (bracket) {
        const am = bracket.match(/ahead (\d+)/)
        const bm = bracket.match(/behind (\d+)/)
        if (am) ahead = Number(am[1])
        if (bm) behind = Number(bm[1])
      }
    }
  }
  for (let i = startIdx; i < tokens.length; i++) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    const filePath = entry.slice(3)
    let origPath
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      origPath = tokens[i + 1]
      i++
    }
    const code = x + y
    const conflicted = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(code)
    const untracked = code === '??'
    const staged = !conflicted && !untracked && x !== ' '
    const unstaged = !conflicted && !untracked && y !== ' '
    let label = 'other'
    if (conflicted) label = 'conflicted'
    else if (untracked) label = 'untracked'
    else if (staged) label = 'staged'
    else if (unstaged) label = 'modified'
    files.push({
      path: filePath,
      origPath: origPath || undefined,
      indexStatus: x,
      workStatus: y,
      staged,
      unstaged,
      untracked,
      conflicted,
      label,
    })
  }
  const status = {
    branch: branch || (detached ? 'HEAD' : ''),
    detached,
    upstream,
    ahead,
    behind,
    staged: files.filter((f) => f.staged).length,
    modified: files.filter((f) => f.unstaged && !f.untracked && !f.conflicted).length,
    untracked: files.filter((f) => f.untracked).length,
    conflicted: files.filter((f) => f.conflicted).length,
    dirty: files.length > 0,
    files,
  }
  return status
}

/** 解析 `git for-each-ref --format=%(refname:short)%09%(objectname)%09%(upstream:short)%09%(subject) refs/heads` */
function parseBranchRefs(rawStdout, currentBranch = '') {
  return String(rawStdout || '')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim())
    .map((line) => {
      const [name, commitSha, upstream, subject] = line.split('\t')
      return {
        name,
        current: name === currentBranch,
        commitSha,
        upstream: upstream || undefined,
        subject: subject || '',
      }
    })
}

/** 解析 `git log --pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s%x1e` */
function parseCommitLog(rawStdout) {
  return String(rawStdout || '')
    .split('\x1e')
    .map((entry) => entry.replace(/^\n+/, ''))
    .filter(Boolean)
    .map((entry) => {
      const fields = entry.split('\x1f')
      return {
        sha: fields[0] || '',
        parents: (fields[1] || '').split(/\s+/).filter(Boolean),
        authorName: fields[2] || '',
        authorEmail: fields[3] || '',
        date: fields[4] || '',
        refs: (fields[5] || '').replace(/^HEAD -> /, '').trim(),
        subject: fields[6] || '',
      }
    })
}

/** 解析 `git stash list --format=%gd%x1f%H%x1f%aI%x1f%gs` */
function parseStashList(rawOutput) {
  return String(rawOutput || '')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim())
    .map((line) => {
      const fields = line.split('\x1f')
      return {
        ref: fields[0] || '',
        sha: fields[1] || '',
        date: fields[2] || undefined,
        message: fields.slice(3).join('\x1f') || '',
      }
    })
    .filter((entry) => /^stash@\{\d+\}$/.test(entry.ref))
}

/** 解析 `git stash show --name-status --format= <ref>` */
function parseStashFiles(rawOutput) {
  return String(rawOutput || '')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim())
    .map((line) => {
      const fields = line.split('\t')
      const status = (fields[0] || '').trim()
      if (!status || fields.length < 2) return null
      if (fields.length >= 3) return { status, path: fields[2] || '', origPath: fields[1] || undefined }
      return { status, path: fields[1] || '' }
    })
    .filter((entry) => entry && entry.path)
}

/** 解析 `git status --porcelain=v1 --ignored=matching -z` 中的被忽略条目 */
function parseIgnoredFiles(rawStdout) {
  const tokens = String(rawStdout || '').split('\u0000')
  const result = []
  for (const token of tokens) {
    if (!token || !token.startsWith('!! ')) continue
    const filePath = token.slice(3)
    if (filePath) result.push(filePath)
  }
  return result
}

/** 解析 `git blame --line-porcelain [rev] -- <file>`，最多返回 limit 行 */
function parseBlamePorcelain(rawStdout, limit = 2000) {
  const lines = String(rawStdout || '').split('\n')
  const result = []
  let truncated = false
  let i = 0
  while (i < lines.length) {
    const header = lines[i]
    const match = header.match(/^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/)
    if (!match) {
      i++
      continue
    }
    const entry = { sha: match[1], line: Number(match[2]), author: '', time: undefined, summary: '', content: '' }
    i++
    while (i < lines.length && !lines[i].startsWith('\t')) {
      const meta = lines[i]
      if (meta.startsWith('author ')) entry.author = meta.slice(7)
      else if (meta.startsWith('author-time ')) {
        const ts = Number(meta.slice(12))
        if (Number.isFinite(ts)) entry.time = ts
      } else if (meta.startsWith('summary ')) entry.summary = meta.slice(8)
      i++
    }
    if (i < lines.length && lines[i].startsWith('\t')) {
      entry.content = lines[i].slice(1)
      i++
    }
    result.push(entry)
    if (result.length >= limit) {
      truncated = i < lines.length
      break
    }
  }
  return { lines: result, truncated }
}

/** 解析 `git for-each-ref refs/tags --format=%(refname:short)%x1f%(objectname)%x1f%(*objectname)%x1f%(creatordate:iso-strict)%x1f%(subject)` */
function parseTagRefs(rawStdout) {
  return String(rawStdout || '')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim())
    .map((line) => {
      const fields = line.split('\x1f')
      const peeled = fields[2] || ''
      return {
        name: fields[0] || '',
        sha: peeled || fields[1] || '',
        date: fields[3] || undefined,
        subject: fields[4] || '',
        annotated: !!peeled,
      }
    })
    .filter((tag) => tag.name)
}

/** 解析 `git for-each-ref refs/remotes --format=%(refname:short)%x1f%(objectname)%x1f%(subject)` */
function parseRemoteBranches(rawStdout) {
  return String(rawStdout || '')
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim())
    .map((line) => {
      const fields = line.split('\x1f')
      return {
        name: fields[0] || '',
        sha: fields[1] || '',
        subject: fields[2] || '',
        localName: (fields[0] || '').split('/').slice(1).join('/'),
      }
    })
    .filter((branch) => branch.name && branch.name.includes('/') && !branch.name.endsWith('/HEAD'))
}

/** 将统一 diff 拆分为文件块与各自 hunk（用于按块暂存/丢弃） */
function splitUnifiedDiff(patch) {
  const lines = String(patch || '').replace(/\r\n/g, '\n').split('\n')
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  const sections = []
  let current = null
  let inHunk = false
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current) {
        if (current.currentHunk) current.hunks.push(current.currentHunk.join('\n'))
        sections.push(current)
      }
      current = { headerLines: [line], hunks: [], currentHunk: null }
      inHunk = false
      continue
    }
    if (!current) continue
    if (line.startsWith('@@')) {
      if (current.currentHunk) current.hunks.push(current.currentHunk.join('\n'))
      current.currentHunk = [line]
      inHunk = true
      continue
    }
    if (inHunk && current.currentHunk) {
      current.currentHunk.push(line)
      continue
    }
    current.headerLines.push(line)
  }
  if (current) {
    if (current.currentHunk) current.hunks.push(current.currentHunk.join('\n'))
    sections.push(current)
  }
  return sections.map((section) => ({ header: section.headerLines.join('\n'), hunks: section.hunks }))
}

module.exports = {
  parseStatusPorcelain,
  parseBranchRefs,
  parseCommitLog,
  parseStashList,
  parseStashFiles,
  parseIgnoredFiles,
  parseBlamePorcelain,
  parseTagRefs,
  parseRemoteBranches,
  splitUnifiedDiff,
}
