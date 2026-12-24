<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { escapeHtml } from '@/shared/format'
import { openExternalUrl } from '@/platform/files'

const props = withDefaults(
  defineProps<{
    source?: string
    /** 用于解析相对图片/链接地址，例如 https://gitee.com/owner/repo/raw/main/ */
    baseUrl?: string
    emptyText?: string
  }>(),
  { source: '', baseUrl: '', emptyText: '' },
)

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  highlight(str: string, lang: string): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return `<pre class="hljs"><code>${hljs.highlight(str, { language: lang, ignoreIllegals: true }).value}</code></pre>`
      } catch {
        // fallthrough
      }
    }
    return `<pre class="hljs"><code>${escapeHtml(str)}</code></pre>`
  },
})

const container = ref<HTMLElement | null>(null)

const rendered = computed(() => {
  const source = (props.source || '').replace(/\r\n/g, '\n')
  if (!source.trim()) return ''
  let html = md.render(source)
  html = DOMPurify.sanitize(html, {
    FORBID_TAGS: ['style', 'script', 'iframe', 'form', 'input', 'button', 'textarea', 'select', 'object', 'embed', 'meta', 'link'],
    FORBID_ATTR: ['style', 'onerror', 'onclick', 'onload'],
    ADD_ATTR: ['target', 'rel'],
    ALLOW_DATA_ATTR: false,
  })
  return html
})

function isAbsoluteUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
}

function decorate() {
  const root = container.value
  if (!root) return
  let base: URL | null = null
  try {
    base = props.baseUrl ? new URL(props.baseUrl) : null
  } catch {
    base = null
  }
  root.querySelectorAll('a').forEach((a) => {
    const href = (a.getAttribute('href') ?? '').trim()
    if (!href || href.startsWith('#') || isAbsoluteUrl(href)) {
      if (/^https?:\/\//i.test(href)) {
        a.setAttribute('target', '_blank')
        a.setAttribute('rel', 'noopener noreferrer')
      }
      return
    }
    if (!base) return
    try {
      // 相对链接在 Markdown 预览中指向 Gitee 对应页面（raw 目录 → blob 目录）
      const linkBase = props.baseUrl.replace('/raw/', '/blob/')
      const resolved = href.startsWith('/')
        ? new URL(href, base.origin).toString()
        : new URL(href, linkBase.endsWith('/') ? linkBase : `${linkBase}/`).toString()
      a.setAttribute('href', resolved)
      if (/^https?:\/\//i.test(resolved)) {
        a.setAttribute('target', '_blank')
        a.setAttribute('rel', 'noopener noreferrer')
      }
    } catch {
      // ignore
    }
  })
  root.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim()
    if (src && !isAbsoluteUrl(src) && base) {
      try {
        // '/' 开头按站点根解析；'./'、'../'、'images/x.png' 等相对路径按当前文件所在目录解析
        const resolved = src.startsWith('/') ? new URL(src, base.origin).toString() : new URL(src, props.baseUrl).toString()
        img.setAttribute('src', resolved)
      } catch {
        // ignore
      }
    }
    img.setAttribute('loading', 'lazy')
    img.setAttribute('referrerpolicy', 'no-referrer')
  })
}

onMounted(decorate)
watch(rendered, () => {
  queueMicrotask(decorate)
})

function onClick(event: MouseEvent) {
  const target = (event.target as HTMLElement | null)?.closest('a')
  if (!target) return
  const href = target.getAttribute('href') ?? ''
  if (/^https?:\/\//i.test(href)) {
    event.preventDefault()
    void openExternalUrl(href)
  }
}
</script>

<template>
  <div v-if="rendered" ref="container" class="markdown-body" @click="onClick" v-html="rendered" />
  <div v-else class="gm-muted gm-small">{{ emptyText }}</div>
</template>
