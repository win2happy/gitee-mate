<script setup lang="ts">
import { ref, watch } from 'vue'

/**
 * 静态 HTML 本地预览：
 * - 通过同源宿主页 iframe（sandbox="allow-scripts"，无 same-origin）隔离渲染，脚本可执行但无法访问应用页面与登录态；
 * - 注入 <base> 指向当前文件所在仓库 raw 目录，相对路径的 CSS / JS / 图片按真实目录解析；
 * - 若提供 resolveAsset（经已鉴权 API 读取仓库文件），则把相对引用的样式、脚本、图片、字体内联为 data URL，
 *   使私有 / 企业仓库在 raw 地址无登录态返回 403 时仍可正常预览；
 * - 保留内联脚本与样式，移除自动刷新与原有 base，避免重定向或资源基准被篡改。
 */
const props = defineProps<{
  source: string
  baseUrl?: string
  filename?: string
  /** 全屏模式下铺满可用高度 */
  fullscreen?: boolean
  /** 当前 HTML 文件在仓库内的目录（如 docs/sub），用于解析相对资源路径 */
  dirPath?: string
  /** 经鉴权接口读取仓库内文件并返回 data: URL；失败返回 null */
  resolveAsset?: (repoPath: string) => Promise<string | null>
}>()

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const harnessUrl = new URL('html-preview.html', typeof window === 'undefined' ? 'http://localhost/' : window.location.href).toString()

const previewHtml = ref('')
const renderKey = ref(0)
const frameRef = ref<HTMLIFrameElement | null>(null)
let postedKey = -1
let buildSeq = 0

function normalizeDir(dir: string): string {
  return dir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

function dirnameOf(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx > 0 ? path.slice(0, idx) : ''
}

function safeDecode(seg: string): string {
  try {
    return decodeURIComponent(seg)
  } catch {
    return seg
  }
}

/**
 * 把 HTML / CSS 中的相对 URL 解析为仓库内路径。
 * - 跳过绝对地址（http/https/协议相对）、data:/blob: 等内联协议与纯锚点；
 * - 以 / 开头时优先按仓库根路径解析，失败后回退为相对当前文件目录（静态原型常把自身目录当站点根）。
 */
function repoPathCandidates(url: string, fromDir: string): string[] {
  const raw = (url || '').trim()
  if (!raw || raw.startsWith('#')) return []
  if (/^(data:|blob:|mailto:|javascript:|tel:|about:)/i.test(raw)) return []
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) return []
  const pathPart = raw.split(/[?#]/)[0]
  if (!pathPart) return []

  const encodeDir = (dir: string) => dir.split('/').filter(Boolean).map(encodeURIComponent).join('/')
  const toRepoPath = (pathname: string): string | null => {
    const segs = pathname.split('/').filter(Boolean).map(safeDecode)
    return segs.length ? segs.join('/') : null
  }

  const resolved: string[] = []
  if (pathPart.startsWith('/')) {
    try {
      const rootResolved = toRepoPath(new URL(pathPart, 'https://repo.invalid/').pathname)
      if (rootResolved) resolved.push(rootResolved)
    } catch {
      /* ignore */
    }
    if (fromDir) {
      const base = `https://repo.invalid/${encodeDir(fromDir)}/`
      try {
        const relResolved = toRepoPath(new URL(pathPart.replace(/^\/+/, ''), base).pathname)
        if (relResolved && !resolved.includes(relResolved)) resolved.push(relResolved)
      } catch {
        /* ignore */
      }
    }
    return resolved
  }

  const base = `https://repo.invalid/${fromDir ? `${encodeDir(fromDir)}/` : ''}`
  try {
    const rel = toRepoPath(new URL(pathPart, base).pathname)
    if (rel) resolved.push(rel)
  } catch {
    /* ignore */
  }
  return resolved
}

type AssetContext = {
  dirPath: string
  resolveAsset?: (repoPath: string) => Promise<string | null>
  cache: Map<string, Promise<string | null>>
}

function fetchAssetDataUrl(ctx: AssetContext, repoPath: string): Promise<string | null> {
  if (!ctx.resolveAsset) return Promise.resolve(null)
  let pending = ctx.cache.get(repoPath)
  if (!pending) {
    pending = ctx.resolveAsset(repoPath).catch(() => null)
    ctx.cache.set(repoPath, pending)
  }
  return pending
}

async function inlineUrl(url: string, fromDir: string, ctx: AssetContext): Promise<string | null> {
  if (!ctx.resolveAsset) return null
  for (const candidate of repoPathCandidates(url, fromDir)) {
    const dataUrl = await fetchAssetDataUrl(ctx, candidate)
    if (dataUrl) return dataUrl
  }
  return null
}

function dataUrlToText(dataUrl: string): string | null {
  const match = /^data:([^,]*?)(;base64)?,([\s\S]*)$/.exec(dataUrl)
  if (!match) return null
  try {
    if (!match[2]) return decodeURIComponent(match[3])
    const binary = atob(match[3])
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return null
  }
}

async function replaceAsync(input: string, regex: RegExp, fn: (match: RegExpExecArray) => Promise<string>): Promise<string> {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`
  const re = new RegExp(regex.source, flags)
  const jobs: Array<{ start: number; end: number; promise: Promise<string> }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(input))) {
    if (m[0].length === 0) re.lastIndex++
    const match = m
    jobs.push({ start: match.index, end: match.index + match[0].length, promise: fn(match) })
  }
  if (!jobs.length) return input
  const replacements = await Promise.all(jobs.map((j) => j.promise))
  let out = ''
  let cursor = 0
  jobs.forEach((job, i) => {
    out += input.slice(cursor, job.start) + replacements[i]
    cursor = job.end
  })
  return out + input.slice(cursor)
}

const CSS_URL_RE = /url\(\s*(?:(["'])(.*?)\1|([^)'"\s]+))\s*\)/gi
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*(?:(["'])([^"']+)\1|([^)\s]+))\s*\)|(["'])([^"']+)\4)\s*([^;]*);/gi

async function rewriteCssUrls(css: string, fromDir: string, ctx: AssetContext): Promise<string> {
  return replaceAsync(css, CSS_URL_RE, async (match) => {
    const rawUrl = (match[2] ?? match[3] ?? '').trim()
    const dataUrl = await inlineUrl(rawUrl, fromDir, ctx)
    return dataUrl ? `url("${dataUrl}")` : match[0]
  })
}

async function rewriteCss(css: string, fromDir: string, ctx: AssetContext, depth = 0): Promise<string> {
  let out = css
  if (depth < 4) {
    out = await replaceAsync(out, CSS_IMPORT_RE, async (match) => {
      const rawUrl = (match[2] ?? match[3] ?? match[5] ?? '').trim()
      const media = (match[6] ?? '').trim()
      const dataUrl = await inlineUrl(rawUrl, fromDir, ctx)
      const text = dataUrl ? dataUrlToText(dataUrl) : null
      if (!text) return match[0]
      const targetPath = repoPathCandidates(rawUrl, fromDir)[0] ?? ''
      const rewritten = await rewriteCss(text, targetPath ? dirnameOf(targetPath) : fromDir, ctx, depth + 1)
      return media ? `@media ${media} { ${rewritten} }` : rewritten
    })
  }
  return rewriteCssUrls(out, fromDir, ctx)
}

async function inlineAttr(el: Element, attr: string, ctx: AssetContext, fromDir: string): Promise<void> {
  const value = el.getAttribute(attr)
  if (!value) return
  const dataUrl = await inlineUrl(value, fromDir, ctx)
  if (dataUrl) el.setAttribute(attr, dataUrl)
}

async function inlineSrcset(el: Element, attr: string, ctx: AssetContext, fromDir: string): Promise<void> {
  const value = el.getAttribute(attr)
  if (!value) return
  const parts = value.split(',')
  const rewritten = await Promise.all(
    parts.map(async (part) => {
      const m = /^(\s*)(\S+)([\s\S]*)$/.exec(part)
      if (!m) return part
      const dataUrl = await inlineUrl(m[2], fromDir, ctx)
      return dataUrl ? `${m[1]}${dataUrl}${m[3]}` : part
    }),
  )
  el.setAttribute(attr, rewritten.join(','))
}

async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++]
      await worker(item)
    }
  })
  await Promise.all(runners)
}

async function buildPreviewDocument(rawSource: string): Promise<string> {
  const cleaned = (rawSource ?? '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
  const doc = new DOMParser().parseFromString(cleaned, 'text/html')
  doc.querySelectorAll('meta[http-equiv]').forEach((el) => {
    if ((el.getAttribute('http-equiv') ?? '').toLowerCase() === 'refresh') el.remove()
  })
  doc.querySelectorAll('base').forEach((el) => el.remove())

  const dirPath = normalizeDir(props.dirPath ?? '')
  const ctx: AssetContext = { dirPath, resolveAsset: props.resolveAsset, cache: new Map() }

  const baseTag = props.baseUrl ? `<base href="${escapeAttr(props.baseUrl)}">` : ''
  const inject = '<meta name="referrer" content="no-referrer">'

  if (props.resolveAsset) {
    const htmlDir = ctx.dirPath
    /* 1. 外链样式：经鉴权读取 CSS 后重写其中 url()/@import，并以 <style> 内联 */
    const links = Array.from(doc.querySelectorAll<HTMLLinkElement>('link[href]'))
      .filter((link) => (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet'))
    await runPool(links, 6, async (link) => {
      const href = link.getAttribute('href') ?? ''
      const candidates = repoPathCandidates(href, htmlDir)
      for (const candidate of candidates) {
        const dataUrl = await fetchAssetDataUrl(ctx, candidate)
        const cssText = dataUrl ? dataUrlToText(dataUrl) : null
        if (!cssText) continue
        const rewritten = await rewriteCss(cssText, dirnameOf(candidate), ctx)
        const style = doc.createElement('style')
        const media = link.getAttribute('media')
        if (media) style.setAttribute('media', media)
        style.setAttribute('data-href', href)
        style.textContent = rewritten
        link.replaceWith(style)
        return
      }
    })

    /* 2. 内联 <style> 与 style 属性中的相对资源 */
    const styleEls = Array.from(doc.querySelectorAll('style'))
    await runPool(styleEls, 6, async (style) => {
      const text = style.textContent ?? ''
      if (!/url\(|@import/i.test(text)) return
      style.textContent = await rewriteCss(text, htmlDir, ctx)
    })
    const styled = Array.from(doc.querySelectorAll('[style]'))
    await runPool(styled, 6, async (el) => {
      const value = el.getAttribute('style') ?? ''
      if (!/url\(/i.test(value)) return
      el.setAttribute('style', await rewriteCssUrls(value, htmlDir, ctx))
    })

    /* 3. 外链脚本：经鉴权读取后转为 data URL，保持执行顺序与隔离性 */
    const scripts = Array.from(doc.querySelectorAll<HTMLScriptElement>('script[src]'))
    await runPool(scripts, 6, async (script) => {
      const src = script.getAttribute('src') ?? ''
      const dataUrl = await inlineUrl(src, htmlDir, ctx)
      if (dataUrl) script.setAttribute('src', dataUrl)
    })

    /* 4. 图片 / 音视频 / 字体等资源属性 */
    const attrTargets: Array<[string, string]> = [
      ['img[src]', 'src'],
      ['source[src]', 'src'],
      ['video[src]', 'src'],
      ['video[poster]', 'poster'],
      ['audio[src]', 'src'],
      ['track[src]', 'src'],
      ['embed[src]', 'src'],
      ['input[src]', 'src'],
      ['object[data]', 'data'],
      ['image[href]', 'href'],
    ]
    const attrJobs: Array<{ el: Element; attr: string }> = []
    for (const [selector, attr] of attrTargets) {
      doc.querySelectorAll(selector).forEach((el) => attrJobs.push({ el, attr }))
    }
    await runPool(attrJobs, 6, async ({ el, attr }) => inlineAttr(el, attr, ctx, htmlDir))

    const srcsetTargets: Array<[string, string]> = [
      ['img[srcset]', 'srcset'],
      ['source[srcset]', 'srcset'],
    ]
    const srcsetJobs: Array<{ el: Element; attr: string }> = []
    for (const [selector, attr] of srcsetTargets) {
      doc.querySelectorAll(selector).forEach((el) => srcsetJobs.push({ el, attr }))
    }
    await runPool(srcsetJobs, 6, async ({ el, attr }) => inlineSrcset(el, attr, ctx, htmlDir))
  }

  const head = doc.head
  if (!doc.querySelector('meta[charset]') && !doc.querySelector('meta[http-equiv="Content-Type" i]')) {
    head.insertAdjacentHTML('afterbegin', '<meta charset="utf-8">')
  }
  head.insertAdjacentHTML('afterbegin', inject)

  const doctype = /^<!doctype/i.test(cleaned.trim()) ? '<!DOCTYPE html>' : ''
  let html = doc.documentElement.outerHTML
  // <base> 在 DOMParser 的惰性文档中注入会触发宿主 CSP 的 base-uri 限制并产生控制台报错，改为在序列化结果上拼接
  if (baseTag) html = html.replace(/<head\b[^>]*>/i, (m) => `${m}${baseTag}`)
  return `${doctype}${html}`
}

watch(
  () => [props.source, props.baseUrl, props.dirPath, props.resolveAsset] as const,
  async () => {
    const seq = ++buildSeq
    const html = await buildPreviewDocument(props.source)
    if (seq !== buildSeq) return
    previewHtml.value = html
    renderKey.value++
    postedKey = -1
  },
  { immediate: true },
)

function postPreview() {
  if (postedKey === renderKey.value) return
  postedKey = renderKey.value
  frameRef.value?.contentWindow?.postMessage({ type: 'gitee-mate-html-preview', html: previewHtml.value }, '*')
}
</script>

<template>
  <div class="gm-html-preview" :class="{ 'is-fullscreen': fullscreen }">
    <iframe
      v-if="previewHtml"
      ref="frameRef"
      :key="renderKey"
      class="gm-html-frame"
      :src="harnessUrl"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      :title="filename || 'HTML preview'"
      @load="postPreview"
    />
    <div v-else class="gm-html-preparing" aria-busy="true" />
  </div>
</template>

<style scoped>
.gm-html-preview {
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  overflow: hidden;
  background: #fff;
  min-width: 0;
}
.gm-html-frame {
  display: block;
  width: 100%;
  height: 70vh;
  min-height: 420px;
  border: none;
  background: #fff;
}
.gm-html-preview.is-fullscreen .gm-html-frame {
  height: calc(100vh - 68px);
  min-height: 0;
}
.gm-html-preparing {
  height: 70vh;
  min-height: 420px;
}
.gm-html-preview.is-fullscreen .gm-html-preparing {
  height: calc(100vh - 68px);
  min-height: 0;
}
@media (max-width: 640px) {
  .gm-html-frame,
  .gm-html-preparing {
    height: 64vh;
    min-height: 320px;
  }
  .gm-html-preview.is-fullscreen .gm-html-frame,
  .gm-html-preview.is-fullscreen .gm-html-preparing {
    height: calc(100vh - 64px);
  }
}
</style>
