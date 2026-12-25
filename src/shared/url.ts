/**
 * 规范化 Gitee 返回的资源地址：
 * - 企业/内部账号的头像可能是相对路径（如 `assets/no_portrait.png#GZAOXUN-gzaoxun`、`no_portrait.png#...`），
 *   桌面端 file:// 页面直接使用会被解析成本地文件而报 ERR_FILE_NOT_FOUND；
 * - 统一转为 https://gitee.com/ 绝对地址，并把默认头像相对路径补全为真实可访问的 /assets/no_portrait.png。
 */
export function normalizeGiteeAssetUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const raw = value.trim()
  if (!raw) return undefined
  if (/^(data:|blob:)/i.test(raw)) return raw
  if (raw.startsWith('http://')) return `https://${raw.slice('http://'.length)}`
  if (raw.startsWith('https://')) return raw
  if (raw.startsWith('//')) return `https:${raw}`
  const pathOnly = raw.split('#')[0].split('?')[0].trim()
  if (/(^|\/)no_portrait\.png$/i.test(pathOnly)) return 'https://gitee.com/assets/no_portrait.png'
  try {
    return new URL(raw, 'https://gitee.com/').toString()
  } catch {
    return undefined
  }
}
