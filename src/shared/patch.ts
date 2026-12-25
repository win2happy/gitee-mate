export interface PatchHunkLine {
  type: 'add' | 'del' | 'context' | 'meta'
  oldNo: string
  newNo: string
  text: string
}

export interface PatchHunk {
  file: string
  hunkIndex: number
  header: string
  lines: PatchHunkLine[]
}

function unquoteGitPath(raw: string): string {
  let value = raw.trim()
  if (!value.startsWith('"') || !value.endsWith('"')) return value
  value = value.slice(1, -1)
  // Git 引号路径使用 C 风格转义与八进制 UTF-8 字节（core.quotepath）
  const bytes: number[] = []
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch !== '\\') {
      const encoded = new TextEncoder().encode(ch)
      bytes.push(...encoded)
      continue
    }
    const next = value[i + 1]
    if (next === undefined) break
    if (/[0-7]/.test(next)) {
      const octal = value.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/.test(octal)) {
        bytes.push(parseInt(octal, 8))
        i += 3
        continue
      }
    }
    const map: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }
    if (next in map) bytes.push(map[next])
    else bytes.push(...new TextEncoder().encode(next))
    i += 1
  }
  try {
    return new TextDecoder().decode(new Uint8Array(bytes))
  } catch {
    return raw
  }
}

function pathFromHeader(line: string, prefix: 'a/' | 'b/'): string {
  const raw = line.slice(4).trim()
  const unquoted = unquoteGitPath(raw)
  if (unquoted.startsWith(prefix)) return unquoted.slice(prefix.length)
  return unquoted
}

/** 将 `git diff` 输出拆分并解析为按文件的 hunk 列表，供按块操作与展示使用 */
export function parsePatchHunks(patch: string): PatchHunk[] {
  const text = (patch ?? '').replace(/\r\n/g, '\n')
  if (!text.trim()) return []
  const lines = text.split('\n')
  while (lines.length && lines[lines.length - 1] === '') lines.pop()

  interface Section {
    file: string
    hunks: string[][]
  }
  const sections: Section[] = []
  let current: Section | null = null
  let currentHunk: string[] | null = null
  let oldFile = ''
  let newFile = ''

  const flushHunk = () => {
    if (current && currentHunk) current.hunks.push(currentHunk)
    currentHunk = null
  }
  const flushSection = () => {
    flushHunk()
    if (current) {
      current.file = current.file || newFile || oldFile
      sections.push(current)
    }
    current = null
    oldFile = ''
    newFile = ''
  }

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flushSection()
      current = { file: '', hunks: [] }
      continue
    }
    if (!current) continue
    if (line.startsWith('--- ')) {
      if (pathFromHeader(line, 'a/') !== '/dev/null') oldFile = pathFromHeader(line, 'a/')
      continue
    }
    if (line.startsWith('+++ ')) {
      const candidate = pathFromHeader(line, 'b/')
      if (candidate !== '/dev/null') newFile = candidate
      current.file = newFile || oldFile
      continue
    }
    if (line.startsWith('@@')) {
      flushHunk()
      currentHunk = [line]
      continue
    }
    if (currentHunk) currentHunk.push(line)
  }
  flushSection()

  const result: PatchHunk[] = []
  for (const section of sections) {
    section.hunks.forEach((hunkLines, hunkIndex) => {
      const header = hunkLines[0] || ''
      let oldNo = 0
      let newNo = 0
      const match = header.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      if (match) {
        oldNo = Number(match[1])
        newNo = Number(match[2])
      }
      const parsed: PatchHunkLine[] = []
      for (let i = 1; i < hunkLines.length; i++) {
        const raw = hunkLines[i]
        if (raw.startsWith('+')) {
          parsed.push({ type: 'add', oldNo: '', newNo: String(newNo++), text: raw.slice(1) })
        } else if (raw.startsWith('-')) {
          parsed.push({ type: 'del', oldNo: String(oldNo++), newNo: '', text: raw.slice(1) })
        } else if (raw.startsWith('\\')) {
          parsed.push({ type: 'meta', oldNo: '', newNo: '', text: raw })
        } else {
          parsed.push({ type: 'context', oldNo: String(oldNo++), newNo: String(newNo++), text: raw.startsWith(' ') ? raw.slice(1) : raw })
        }
      }
      result.push({ file: section.file, hunkIndex, header, lines: parsed })
    })
  }
  return result
}
