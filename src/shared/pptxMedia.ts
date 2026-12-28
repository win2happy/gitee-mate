import JSZip from 'jszip'

/**
 * PPTX 内嵌图片资源索引。
 *
 * 第三方解析库（pptx-preview）只加载 `ppt/media/image*` 命名的图片，且对 svg / webp / bmp 等
 * 扩展名统一写成 `data:image/*`（浏览器无法解码）；部分生成器还会写出 `media/xxx.png`、
 * 非 `image` 前缀文件名、反斜杠路径，或把媒体放在幻灯片同级目录（`ppt/slides/media/`）等。
 * 这里直接从 zip 包建立完整、MIME 正确的图片索引，并解析所有 .rels 关系把相对/绝对 Target
 * 映射到真实媒体路径，作为解析库 getMedia 的补充与兜底。
 */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
}

/** 解析库自身能正确生成 data URL 的图片类型，已有结果时无需重复解码 */
const LIBRARY_OK_EXT = new Set(['png', 'jpg', 'jpeg', 'gif'])

/** 浏览器无法直接解码的 Windows 矢量图格式，需先栅格化为 PNG */
const VECTOR_EXT = new Set(['emf', 'wmf', 'emz', 'wmz'])

export type PptxVectorConverter = (bytes: Uint8Array, path: string) => Promise<string | undefined>

export interface PptxMediaIndex {
  /** 规范化的 zip 内媒体路径 → data URL / blob URL */
  urls: Record<string, string>
  /** 同上，小写键（兼容大小写不一致） */
  lower: Record<string, string>
  /** 关系 Target（原始写法和解析库归一化后的写法，小写）→ data URL */
  aliases: Record<string, string>
}

function extensionOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export function pptxImageMimeType(path: string): string {
  return MIME_BY_EXT[extensionOf(path)] ?? ''
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** zip 路径统一为无前导斜杠的正斜杠形式 */
function normalizeZipPath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '')
}

/** 解析库对关系 Target 的归一化规则：把第一个 `../` 换成 `ppt/`，并去掉 `/ppt` 开头的斜杠 */
function libraryTargetPath(target: string): string {
  let value = target.replace('../', 'ppt/')
  if (value.startsWith('/ppt')) value = value.slice(1)
  return value
}

/** 以 baseDir 为基准解析相对 Target（支持 `..`、`.`、反斜杠、百分比编码、绝对包路径） */
function resolvePartTarget(baseDir: string, target: string): string {
  let value = safeDecode(target.trim().replace(/\\/g, '/'))
  if (!value) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return ''
  if (value.startsWith('/')) {
    value = value.replace(/^\/+/, '')
  } else if (baseDir) {
    value = `${baseDir}/${value}`
  }
  const segments: string[] = []
  for (const segment of value.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return segments.join('/')
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function parseRelationships(xml: string): Array<{ target: string; external: boolean }> {
  const list: Array<{ target: string; external: boolean }> = []
  const tagRe = /<Relationship\b[^>]*>/g
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(xml))) {
    const tag = match[0]
    const attr = (name: string): string => {
      const found = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))
      return found ? decodeXmlEntities(found[1] ?? found[2] ?? '') : ''
    }
    const target = attr('Target')
    if (!target) continue
    list.push({ target, external: attr('TargetMode').toLowerCase() === 'external' })
  }
  return list
}

/**
 * 读取 pptx 包内媒体目录下的图片，生成 data URL 索引。
 * @param existing 解析库已经加载的资源（`ppt.pptx.medias`），可复用其中 MIME 正确的条目
 * @param convertVector EMF/WMF 等矢量图转换器；不传时跳过这类资源
 */
export async function buildPptxMediaIndex(
  buffer: ArrayBuffer,
  existing: Record<string, string | undefined> = {},
  convertVector?: PptxVectorConverter,
): Promise<PptxMediaIndex> {
  const urls: Record<string, string> = {}
  const lower: Record<string, string> = {}
  const aliases: Record<string, string> = {}
  const add = (path: string, url: string | undefined) => {
    if (!path || !url) return
    const key = normalizeZipPath(path)
    if (!key) return
    urls[key] = url
    lower[key.toLowerCase()] = url
  }
  const addAlias = (key: string, url: string | undefined) => {
    if (!key || !url) return
    const normalized = normalizeZipPath(safeDecode(key)).toLowerCase()
    if (!normalized) return
    if (!aliases[normalized]) aliases[normalized] = url
  }
  for (const [path, url] of Object.entries(existing)) add(path, url)

  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    return { urls, lower, aliases }
  }
  const allFiles = Object.values(zip.files)
    .filter((entry) => !entry.dir)
    .map((entry) => ({ entry, name: normalizeZipPath(entry.name) }))

  // OPC 规范要求媒体位于 ppt/media/，但部分生成器会把图片放在幻灯片同级目录（如 ppt/slides/media/），
  // 这里按任意 media/ 目录收集图片
  const entries = allFiles.filter(({ name }) => /(?:^|\/)media\//i.test(name))
  const resolved: Array<{ path: string; url: string }> = []
  const resolveEntry = async ({ entry, name }: (typeof entries)[number]): Promise<void> => {
    const ext = extensionOf(name)
    if (VECTOR_EXT.has(ext)) {
      if (!convertVector) return
      try {
        const bytes = await entry.async('uint8array')
        const url = await convertVector(bytes, name)
        if (url) resolved.push({ path: name, url })
      } catch {
        // 单个矢量图转换失败不影响其它图片
      }
      return
    }
    if (!MIME_BY_EXT[ext]) return // 音频 / 视频等非图片资源交给解析库处理
    const reusable = existing[name] ?? existing[name.toLowerCase()] ?? existing[entry.name]
    if (reusable && LIBRARY_OK_EXT.has(ext)) {
      resolved.push({ path: name, url: reusable })
      return
    }
    try {
      const base64 = await entry.async('base64')
      resolved.push({ path: name, url: `data:${MIME_BY_EXT[ext]};base64,${base64}` })
    } catch {
      // 单个损坏文件不影响其它图片
    }
  }
  // 限制并发，兼顾较多 EMF/WMF 时的加载耗时与画布内存占用
  let cursor = 0
  const worker = async () => {
    while (cursor < entries.length) {
      const entry = entries[cursor++]
      await resolveEntry(entry)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, () => worker()))
  for (const item of resolved) add(item.path, item.url)

  const lookupUrl = (path: string): string | undefined => {
    const normalized = normalizeZipPath(safeDecode(path))
    return urls[normalized] ?? lower[normalized.toLowerCase()]
  }

  // 解析全部 .rels：按关系文件所在部件目录还原 Target 指向的真实媒体路径，
  // 覆盖 ../media/x、media/x、./x、/ppt/media/x、../../media/x、反斜杠、百分号编码等写法
  const relsFiles = allFiles.filter(({ name }) => /(?:^|\/)_rels\/[^/]+\.rels$/i.test(name))
  await Promise.all(
    relsFiles.map(async ({ entry, name }) => {
      try {
        const xml = await entry.async('string')
        const slash = name.lastIndexOf('/_rels/')
        const baseDir = slash >= 0 ? name.slice(0, slash) : ''
        for (const rel of parseRelationships(xml)) {
          if (rel.external) continue
          const actual = resolvePartTarget(baseDir, rel.target)
          if (!actual) continue
          const url = lookupUrl(actual)
          if (!url) continue
          // 原始 Target、解码后的 Target、解析库归一化后的 Target，以及绝对 zip 路径都登记别名
          addAlias(rel.target, url)
          addAlias(safeDecode(rel.target), url)
          addAlias(rel.target.replace(/\\/g, '/'), url)
          addAlias(libraryTargetPath(rel.target), url)
          addAlias(libraryTargetPath(safeDecode(rel.target)), url)
          addAlias(actual, url)
        }
      } catch {
        // 单个关系文件损坏不影响图片索引
      }
    }),
  )

  return { urls, lower, aliases }
}

/** 根据原始 Target / 关系路径生成可能的 zip 内路径候选（按优先级排序） */
function candidatePaths(rawPath: string): string[] {
  const list: string[] = []
  const push = (value: string) => {
    const trimmed = value.trim()
    if (trimmed && !list.includes(trimmed)) list.push(trimmed)
  }
  push(rawPath)
  push(safeDecode(rawPath))
  for (const item of [...list]) {
    const normalized = item.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
    push(normalized)
    let stripped = normalized
    while (stripped.startsWith('../')) stripped = stripped.slice(3)
    if (stripped !== normalized) {
      push(stripped)
      push(`ppt/${stripped}`)
    }
    // 逐级去掉前导目录，覆盖 ../slides/media/x、slides/media/x 等相对写法
    const parts = normalized.split('/')
    for (let i = 1; i < parts.length; i++) push(parts.slice(i).join('/'))
    if (!normalized.startsWith('ppt/') && normalized.includes('/')) push(`ppt/${normalized}`)
    const base = normalized.slice(normalized.lastIndexOf('/') + 1)
    if (base) push(base)
  }
  return list
}

/** 将关系里的图片路径解析为可用的 data URL / blob URL */
export function resolvePptxMediaPath(rawPath: string | undefined, index: PptxMediaIndex): string | undefined {
  if (!rawPath) return undefined
  // 外链图片或已就绪的 data / blob 地址直接使用
  if (/^(?:data:|blob:|https?:\/\/)/i.test(rawPath)) return rawPath

  // 1) 关系解析得到的精确别名（带部件目录上下文，可区分不同目录下的同名文件）
  const aliasKeys = [rawPath, safeDecode(rawPath), rawPath.replace(/\\/g, '/')]
  for (const key of aliasKeys) {
    const normalized = normalizeZipPath(key).toLowerCase()
    const hit = index.aliases[normalized]
    if (hit) return hit
  }

  // 2) 直接按规范化路径匹配
  const candidates = candidatePaths(String(rawPath))
  for (const candidate of candidates) {
    const normalized = normalizeZipPath(candidate)
    const hit = index.urls[normalized] ?? index.lower[normalized.toLowerCase()]
    if (hit) return hit
  }

  // 3) 后缀匹配兜底（如 media/image13.png → ppt/slides/media/image13.png），多个命中取路径最短者
  const lowered = candidates.map((item) => normalizeZipPath(item).toLowerCase()).filter(Boolean)
  let bestKey = ''
  let bestUrl: string | undefined
  for (const [key, url] of Object.entries(index.urls)) {
    const lowerKey = key.toLowerCase()
    if (!lowered.some((candidate) => lowerKey.endsWith(`/${candidate}`) || lowerKey === candidate)) continue
    if (!bestUrl || key.length < bestKey.length) {
      bestKey = key
      bestUrl = url
    }
  }
  return bestUrl
}
