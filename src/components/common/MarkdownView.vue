<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { escapeHtml } from '@/shared/format'
import { openExternalUrl } from '@/platform/files'
import { extractMarkdownHeadings } from '@/shared/markdownOutline'

const props = withDefaults(
  defineProps<{
    source?: string
    /** 用于解析相对图片/链接地址，例如 https://gitee.com/owner/repo/raw/main/ */
    baseUrl?: string
    emptyText?: string
    /** 是否显示标题大纲（长文档预览） */
    outline?: boolean
    outlineTitle?: string
  }>(),
  { source: '', baseUrl: '', emptyText: '', outline: false, outlineTitle: '目录' },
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
const headings = computed(() => (props.outline ? extractMarkdownHeadings(props.source ?? '') : []))
const showOutline = computed(() => props.outline && headings.value.length >= 2)

function focusHeading(index: number) {
  const target = container.value?.querySelector<HTMLElement>(`[data-md-heading="${index}"]`)
  target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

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
  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading, index) => {
    heading.setAttribute('data-md-heading', String(index))
  })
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
  <div v-if="rendered" class="gm-md-shell" :class="{ 'has-outline': showOutline }">
    <nav v-if="showOutline" class="gm-md-outline" aria-label="Markdown outline">
      <div class="gm-md-outline-title">{{ outlineTitle }}</div>
      <button
        v-for="(heading, index) in headings"
        :key="`${index}-${heading.text}`"
        type="button"
        class="gm-md-outline-item"
        :style="{ paddingLeft: `${Math.max(0, heading.level - 1) * 10 + 8}px` }"
        :title="heading.text"
        @click="focusHeading(index)"
      >
        {{ heading.text }}
      </button>
    </nav>
    <div ref="container" class="markdown-body gm-md-content" @click="onClick" v-html="rendered" />
  </div>
  <div v-else class="gm-muted gm-small">{{ emptyText }}</div>
</template>

<style scoped>
.gm-md-shell {
  display: flex;
  gap: 14px;
  align-items: flex-start;
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.gm-md-shell.has-outline .gm-md-content {
  flex: 1;
  min-width: 0;
}
.gm-md-content {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.gm-md-outline {
  width: 180px;
  flex: none;
  max-height: 60vh;
  overflow-y: auto;
  padding: 8px 6px;
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius-sm);
  background: var(--gm-surface-2);
  position: sticky;
  top: 0;
}
.gm-md-outline-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--gm-text-tertiary);
  padding: 0 8px 6px;
}
.gm-md-outline-item {
  display: block;
  width: 100%;
  border: none;
  background: transparent;
  color: var(--gm-text-secondary);
  font-size: 12px;
  line-height: 1.4;
  text-align: left;
  padding: 4px 8px;
  border-radius: 4px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gm-md-outline-item:hover {
  background: var(--gm-primary-soft);
  color: var(--gm-primary);
}
.gm-md-content :deep([data-md-heading]) {
  scroll-margin-top: 16px;
}
@media (max-width: 640px) {
  .gm-md-shell {
    flex-direction: column;
    align-items: stretch;
  }
  .gm-md-shell.has-outline .gm-md-content {
    flex: none;
  }
  .gm-md-outline {
    width: 100%;
    max-height: 140px;
    position: static;
  }
}
</style>
