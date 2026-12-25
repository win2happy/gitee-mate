export interface MarkdownHeading {
  level: number
  text: string
}

/** 提取 Markdown 标题（跳过 fenced code block 与行内代码），用于预览目录大纲 */
export function extractMarkdownHeadings(source: string): MarkdownHeading[] {
  const result: MarkdownHeading[] = []
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
  let inFence = false
  let fenceMarker = ''
  for (const line of lines) {
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (fence) {
      const marker = fence[1][0]
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    const match = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (!match) continue
    const text = match[2]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*_~`]/g, '')
      .trim()
    if (text) result.push({ level: match[1].length, text })
  }
  return result
}
