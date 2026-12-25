/**
 * 文件名搜索排序：命中越靠前分数越低。
 * - 0：文件名完全匹配
 * - 1：文件名前缀匹配
 * - 2：文件名包含
 * - 3：仅路径包含
 * - -1：未命中
 */
export function fileMatchScore(label: string, path: string, query: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return -1
  const name = label.toLowerCase()
  if (name === q) return 0
  if (name.startsWith(q)) return 1
  if (name.includes(q)) return 2
  if (path.toLowerCase().includes(q)) return 3
  return -1
}

export interface RankedFile {
  score: number
  label: string
  path: string
}

/** 过滤并按命中质量排序，限制返回条数 */
export function rankFileMatches<T>(
  items: T[],
  getLabel: (item: T) => string,
  getPath: (item: T) => string,
  query: string,
  limit: number,
): Array<{ item: T; score: number }> {
  const ranked: Array<{ item: T; score: number; label: string; path: string }> = []
  for (const item of items) {
    const label = getLabel(item)
    const path = getPath(item)
    const score = fileMatchScore(label, path, query)
    if (score >= 0) ranked.push({ item, score, label, path })
  }
  ranked.sort((a, b) => a.score - b.score || a.label.length - b.label.length || a.path.localeCompare(b.path))
  return ranked.slice(0, Math.max(0, limit)).map(({ item, score }) => ({ item, score }))
}
