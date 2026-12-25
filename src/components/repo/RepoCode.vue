<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import { Document, Folder, Picture, Refresh, Plus, Download, ArrowLeft, Edit, Delete, Clock, Upload, CopyDocument, Link, Warning, ZoomIn, ZoomOut, FullScreen, ScaleToOriginal, View, Star, StarFilled, Close, MoreFilled, Search } from '@element-plus/icons-vue'
import type { Branch, Commit, FileFavoriteEntry, Repo, RepoContent, Tag } from '@/shared/types'
import { truncate, formatBytes, formatDateTime, formatRelative, shortSha, fileKind, copyToClipboard } from '@/shared/format'
import { normalizeRepoPath, sanitizeFileName, isSafeRelativePath } from '@/shared/redact'
import { openExternalUrl } from '@/platform/files'
import { invalidateCache } from '@/storage/cache'
import { GITEE_API_BASE } from '@/api/client'
import { createFile, deleteFile, fetchBranches, fetchCommits, fetchContents, fetchFileBlob, fetchFileRaw, fetchTags, updateFile } from '@/api/gitee'
import { isGiteeApiError, toGiteeApiError } from '@/shared/errors'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'
import { useDownloadStore } from '@/stores/download'
import { useUiStore } from '@/stores/ui'
import { useLogStore } from '@/stores/log'
import { useFileFavoritesStore } from '@/stores/fileFavorites'
import { useFullscreenPreview } from '@/composables/useFullscreenPreview'
import CodeView from '@/components/common/CodeView.vue'
import MarkdownView from '@/components/common/MarkdownView.vue'
import HtmlPreview from '@/components/common/HtmlPreview.vue'
import StateBlock from '@/components/common/StateBlock.vue'
import CopyText from '@/components/common/CopyText.vue'
/* PDF / Word / Excel 预览组件按需加载，避免把 pdf.js、SheetJS 打入首屏包 */
const PdfPreview = defineAsyncComponent(() => import('@/components/common/PdfPreview.vue'))
const DocxPreview = defineAsyncComponent(() => import('@/components/common/DocxPreview.vue'))
const SpreadsheetPreview = defineAsyncComponent(() => import('@/components/common/SpreadsheetPreview.vue'))
const PptxPreview = defineAsyncComponent(() => import('@/components/common/PptxPreview.vue'))
const LegacyDocPreview = defineAsyncComponent(() => import('@/components/common/LegacyDocPreview.vue'))

const props = defineProps<{
  owner: string
  repoName: string
  repoInfo: Repo
  canWrite: boolean
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const accountStore = useAccountStore()
const settingsStore = useSettingsStore()
const downloads = useDownloadStore()
const ui = useUiStore()
const logStore = useLogStore()

const fullName = computed(() => `${props.owner}/${props.repoName}`)
const accountId = computed(() => accountStore.currentAccountId)
const fileFavorites = useFileFavoritesStore()

/* 收藏的文件与文件夹（快捷访问） */
const repoFavorites = computed(() => {
  const acc = accountId.value
  return acc ? fileFavorites.listForRepo(acc, fullName.value) : []
})

function isPathFavorite(path: string): boolean {
  const acc = accountId.value
  return !!acc && fileFavorites.isFavorite(acc, fullName.value, path)
}

function currentFavoriteRef(): string | undefined {
  return selectedRef.value && selectedRef.value !== props.repoInfo.defaultBranch ? selectedRef.value : undefined
}

async function togglePathFavorite(path: string, kind: 'file' | 'dir', name?: string) {
  const acc = accountId.value
  if (!acc || !path) return
  const label = name || path.split('/').pop() || path
  try {
    const added = await fileFavorites.toggle({ accountId: acc, repoFullName: fullName.value, path, name: label, kind, ref: currentFavoriteRef() })
    if (added) ui.success(t('code.favoriteAdded', { name: label }))
    else ui.info(t('code.favoriteRemoved', { name: label }))
  } catch {
    ui.error(t('code.favoriteFailed'))
  }
}

function openFavorite(fav: FileFavoriteEntry) {
  const query: Record<string, string> = { tab: 'code', path: fav.path }
  const targetRef = fav.ref || props.repoInfo.defaultBranch || 'master'
  if (targetRef && targetRef !== props.repoInfo.defaultBranch) query.ref = targetRef
  void router.push({ path: route.path, query })
}

async function removeFavorite(fav: FileFavoriteEntry) {
  const acc = accountId.value
  if (!acc) return
  await fileFavorites.remove(acc, fullName.value, fav.path)
  ui.info(t('code.favoriteRemoved', { name: fav.name }))
}

const branches = ref<Branch[]>([])
const tags = ref<Tag[]>([])
const refsLoading = ref(false)
const selectedRef = ref<string>(String(route.query.ref || props.repoInfo.defaultBranch || 'master'))

const basePath = computed(() => normalizeRepoPath(String(route.query.path ?? '')))
const isFileView = computed(() => !!basePath.value && currentEntry.value !== null && currentEntry.value.type !== 'dir')

const loading = ref(false)
const error = ref('')
const errorCode = ref('')
const entries = ref<RepoContent[]>([])
const currentEntry = ref<RepoContent | null>(null)
const latestCommit = ref<Commit | null>(null)

/* 文件内容 */
const fileLoading = ref(false)
const fileError = ref('')
const fileErrorCode = ref('')
const fileText = ref('')
const fileBlobUrl = ref('')
const fileTooLarge = ref(false)
/** PDF / Word / Excel 本地预览：原始 Blob，不依赖在线 Office 服务 */
const officeBlob = ref<Blob | null>(null)
const OFFICE_PREVIEW_LIMIT = 20 * 1024 * 1024
type OfficePreviewKind = 'pdf' | 'docx' | 'excel' | 'pptx' | 'doc'
function officePreviewKindOf(name: string): OfficePreviewKind | null {
  if (/\.pdf$/i.test(name)) return 'pdf'
  if (/\.docx$/i.test(name)) return 'docx'
  if (/\.(xlsx|xls)$/i.test(name)) return 'excel'
  if (/\.pptx$/i.test(name)) return 'pptx'
  if (/\.doc$/i.test(name)) return 'doc'
  return null
}
const officePreviewKind = computed<OfficePreviewKind | null>(() => officePreviewKindOf(currentEntry.value?.name ?? ''))
const legacyOfficeFile = computed(() => /\.(ppt|rtf|wps|et|dps)$/i.test(currentEntry.value?.name ?? ''))

/* 图片缩放 */
const imageZoom = ref(1)
const imageFit = ref(true)
const imageNatural = reactive({ width: 0, height: 0 })

const isMarkdownFile = computed(() => /\.(md|markdown)$/i.test(currentEntry.value?.name ?? ''))
const isHtmlFile = computed(() => /\.(html?|xhtml)$/i.test(currentEntry.value?.name ?? ''))
const fileKindValue = computed(() => fileKind(currentEntry.value?.name ?? ''))

/* 图片 / Markdown / 文本：由 RepoCode 统一提供全屏预览层（PDF / Office 由各自组件工具栏全屏） */
type InlinePreviewKind = 'image' | 'markdown' | 'html' | 'text'
const inlinePreviewKind = computed<InlinePreviewKind | null>(() => {
  if (!currentEntry.value || officePreviewKind.value) return null
  if (fileKindValue.value === 'image') return 'image'
  if (isHtmlFile.value) return 'html'
  if (isMarkdownFile.value) return 'markdown'
  if (fileKindValue.value === 'text') return 'text'
  return null
})
const canInlineFullscreen = computed(() => {
  if (!inlinePreviewKind.value || fileLoading.value || !!fileError.value || fileTooLarge.value) return false
  if (inlinePreviewKind.value === 'image') return !!fileBlobUrl.value
  return true
})
const inlineFsBodyRef = ref<HTMLElement | null>(null)
const {
  isFullscreen: inlineFullscreen,
  toggle: toggleInlineFullscreen,
  exit: exitInlineFullscreen,
} = useFullscreenPreview((full) => {
  if (full) void nextTick(() => inlineFsBodyRef.value?.focus({ preventScroll: true }))
})

watch(
  () => [currentEntry.value?.path, selectedRef.value] as const,
  () => {
    if (inlineFullscreen.value) exitInlineFullscreen()
  },
)
/* Markdown 文件的查看方式：预览（渲染）/ 源码 */
const mdViewMode = ref<'preview' | 'source'>('preview')
const markdownBaseUrl = computed(() => {
  const entry = currentEntry.value
  if (!entry) return ''
  const dir = entry.path.split('/').slice(0, -1).join('/')
  const encodedDir = dir ? `${dir.split('/').map(encodeURIComponent).join('/')}/` : ''
  return `https://gitee.com/${fullName.value}/raw/${selectedRef.value}/${encodedDir}`
})

/* 当前文件所在目录（仓库内相对路径，无首尾斜杠） */
const currentDirPath = computed(() => {
  const path = currentEntry.value?.path ?? ''
  const idx = path.lastIndexOf('/')
  return idx > 0 ? path.slice(0, idx) : ''
})

/* 静态 HTML 相对资源：通过已鉴权 API 读取并转为 data URL，避免私有 / 企业仓库 raw 403 导致样式脚本丢失 */
const ASSET_MIME_BY_EXT: Record<string, string> = {
  css: 'text/css;charset=utf-8',
  js: 'text/javascript;charset=utf-8',
  mjs: 'text/javascript;charset=utf-8',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  html: 'text/html;charset=utf-8',
  htm: 'text/html;charset=utf-8',
}
const HTML_ASSET_LIMIT = 6 * 1024 * 1024

function assetMimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return ASSET_MIME_BY_EXT[ext] || 'application/octet-stream'
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

async function resolveHtmlAsset(repoPath: string): Promise<string | null> {
  const acc = accountId.value
  if (!acc || !repoPath) return null
  try {
    const blob = await fetchFileBlob(acc, props.owner, props.repoName, repoPath, selectedRef.value)
    if (blob.size > HTML_ASSET_LIMIT) return null
    const guessed = assetMimeOf(repoPath)
    const type = guessed !== 'application/octet-stream' ? guessed : blob.type || guessed
    return await blobToDataUrl(new Blob([blob], { type }))
  } catch {
    return null
  }
}

const isBranchRef = computed(() => branches.value.some((b) => b.name === selectedRef.value))
const refIsDefault = computed(() => selectedRef.value === props.repoInfo.defaultBranch)

const breadcrumbs = computed(() => {
  const parts = basePath.value.split('/').filter(Boolean)
  const crumbs: Array<{ name: string; path: string }> = []
  let acc = ''
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part
    crumbs.push({ name: part, path: acc })
  }
  return crumbs
})

const rawFileUrl = computed(() => {
  if (!currentEntry.value) return ''
  const encoded = currentEntry.value.path.split('/').map(encodeURIComponent).join('/')
  return `${GITEE_API_BASE}/repos/${encodeURIComponent(props.owner)}/${encodeURIComponent(props.repoName)}/raw/${encoded}?ref=${encodeURIComponent(selectedRef.value)}`
})

const archiveUrl = computed(() => {
  const p = basePath.value
  return `${GITEE_API_BASE}/repos/${encodeURIComponent(props.owner)}/${encodeURIComponent(props.repoName)}/zipball?ref=${encodeURIComponent(selectedRef.value)}${p ? `&expected_path=${encodeURIComponent(p)}` : ''}`
})

async function copyText(text: string) {
  if (!text) return
  const ok = await copyToClipboard(text)
  if (ok) ui.success(t('common.copied'))
  else ui.error(t('common.copyFailed'))
}

function onFileCommand(command: string) {
  const entry = currentEntry.value
  if (!entry) return
  if (command === 'copy-path') void copyText(entry.path)
  else if (command === 'copy-link') {
    if (rawFileUrl.value) void copyText(rawFileUrl.value)
  } else if (command === 'favorite') void togglePathFavorite(entry.path, 'file', entry.name)
  else if (command === 'fullscreen') toggleInlineFullscreen()
  else if (command === 'download') void downloadFile()
  else if (command === 'edit') openEditDialog()
  else if (command === 'delete') void removeCurrentFile()
  else if (command === 'history') openHistory()
  else if (command === 'open-gitee') {
    void openExternalUrl(entry.htmlUrl || `https://gitee.com/${fullName.value}/blob/${selectedRef.value}/${entry.path}`)
  }
}

function onNavCommand(command: string) {
  if (command === 'refresh') void refresh()
  else if (command === 'favorite-dir') {
    if (basePath.value) void togglePathFavorite(basePath.value, 'dir', breadcrumbs.value[breadcrumbs.value.length - 1]?.name || basePath.value.split('/').pop())
  } else if (command === 'new-file') openCreateDialog()
  else if (command === 'download-dir') void downloadDirectory()
}

/* 移动端面包屑单行横向滚动，始终滚到当前目录 */
const crumbsRef = ref<HTMLElement | null>(null)
function scrollCrumbsToEnd() {
  void nextTick(() => {
    const el = crumbsRef.value
    if (el) el.scrollLeft = el.scrollWidth
  })
}
watch(basePath, scrollCrumbsToEnd, { flush: 'post' })

function goQuery(patch: Record<string, string | undefined>) {
  const query: Record<string, string> = {}
  const merged: Record<string, string | undefined> = {
    tab: 'code',
    ref: selectedRef.value !== props.repoInfo.defaultBranch ? selectedRef.value : undefined,
    path: basePath.value || undefined,
    ...patch,
  }
  for (const [key, value] of Object.entries(merged)) {
    if (value) query[key] = value
  }
  void router.push({ path: route.path, query })
}

function setRef(value: string) {
  selectedRef.value = value
  goQuery({ ref: value === props.repoInfo.defaultBranch ? undefined : value, path: undefined })
}

function openDir(path: string) {
  goQuery({ path: path || undefined })
}

function openFile(item: RepoContent) {
  goQuery({ path: item.path })
}

function goUp() {
  if (!basePath.value) return
  const parts = basePath.value.split('/')
  parts.pop()
  openDir(parts.join('/'))
}

function clearFileResources() {
  if (fileBlobUrl.value) {
    URL.revokeObjectURL(fileBlobUrl.value)
    fileBlobUrl.value = ''
  }
  officeBlob.value = null
}

async function loadRefs() {
  if (!accountId.value) return
  refsLoading.value = true
  try {
    const [branchRes, tagRes] = await Promise.allSettled([
      fetchBranches(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100, defaultBranch: props.repoInfo.defaultBranch }),
      fetchTags(accountId.value, props.owner, props.repoName, { page: 1, perPage: 100 }),
    ])
    if (branchRes.status === 'fulfilled') branches.value = branchRes.value.items
    if (tagRes.status === 'fulfilled') tags.value = tagRes.value.items
    if (!selectedRef.value) selectedRef.value = props.repoInfo.defaultBranch
  } finally {
    refsLoading.value = false
  }
}

async function loadLatestCommit() {
  if (!accountId.value) return
  try {
    const result = await fetchCommits(accountId.value, props.owner, props.repoName, { sha: selectedRef.value, path: basePath.value || undefined, page: 1, perPage: 1 })
    latestCommit.value = result.items[0] ?? null
  } catch {
    latestCommit.value = null
  }
}

async function loadFileContent(entry: RepoContent) {
  if (!accountId.value) return
  clearFileResources()
  fileText.value = ''
  fileTooLarge.value = false
  fileError.value = ''
  fileErrorCode.value = ''
  mdViewMode.value = 'preview'
  const previewKind = officePreviewKindOf(entry.name)
  if (previewKind) {
    if (entry.size !== undefined && entry.size > OFFICE_PREVIEW_LIMIT) {
      fileTooLarge.value = true
      return
    }
    fileLoading.value = true
    try {
      officeBlob.value = await fetchFileBlob(accountId.value, props.owner, props.repoName, entry.path, selectedRef.value)
    } catch (err) {
      const apiError = toGiteeApiError(err)
      fileError.value = apiError.message
      fileErrorCode.value = apiError.code
    } finally {
      fileLoading.value = false
    }
    return
  }
  const kind = fileKind(entry.name)
  if (entry.size !== undefined && entry.size > 1_000_000) {
    fileTooLarge.value = true
    return
  }
  if (kind === 'binary') return
  fileLoading.value = true
  try {
    if (kind === 'image') {
      const blob = await fetchFileBlob(accountId.value, props.owner, props.repoName, entry.path, selectedRef.value)
      fileBlobUrl.value = URL.createObjectURL(blob)
    } else {
      fileText.value = await fetchFileRaw(accountId.value, props.owner, props.repoName, entry.path, selectedRef.value)
    }
  } catch (err) {
    const apiError = toGiteeApiError(err)
    fileError.value = apiError.message
    fileErrorCode.value = apiError.code
  } finally {
    fileLoading.value = false
  }
}

async function loadPath() {
  if (!accountId.value) return
  loading.value = true
  error.value = ''
  errorCode.value = ''
  entryListReset()
  const path = basePath.value
  try {
    const items = await fetchContents(accountId.value, props.owner, props.repoName, path, selectedRef.value)
    if (path && items.length === 1 && items[0].type !== 'dir' && normalizeRepoPath(items[0].path) === path) {
      currentEntry.value = items[0]
      entries.value = []
      await loadFileContent(items[0])
    } else {
      currentEntry.value = null
      const dirs = items.filter((i) => i.type === 'dir').sort((a, b) => a.name.localeCompare(b.name))
      const files = items.filter((i) => i.type !== 'dir').sort((a, b) => a.name.localeCompare(b.name))
      entries.value = [...dirs, ...files]
    }
    void loadLatestCommit()
  } catch (err) {
    const apiError = toGiteeApiError(err)
    error.value = apiError.message
    errorCode.value = apiError.code
    entries.value = []
    currentEntry.value = null
  } finally {
    loading.value = false
  }
}

function entryListReset() {
  currentEntry.value = null
  clearFileResources()
  imageZoom.value = 1
  imageFit.value = true
  fileText.value = ''
  fileError.value = ''
  fileTooLarge.value = false
}

/* 下载 */
async function downloadFile(entry?: RepoContent) {
  const target = entry ?? currentEntry.value
  if (!target) return
  const url = entry
    ? `${GITEE_API_BASE}/repos/${encodeURIComponent(props.owner)}/${encodeURIComponent(props.repoName)}/raw/${target.path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(selectedRef.value)}`
    : rawFileUrl.value
  await downloads.enqueue({
    url,
    fileName: sanitizeFileName(target.name),
    accountId: accountId.value,
    repoFullName: fullName.value,
    sourceType: 'file',
    needsAuth: true,
  })
}

async function downloadDirectory() {
  const name = basePath.value ? `${props.repoName}-${sanitizeFileName(basePath.value.split('/').pop() || 'dir')}-${selectedRef.value}.zip` : `${props.repoName}-${selectedRef.value}.zip`
  await downloads.enqueue({
    url: archiveUrl.value,
    fileName: sanitizeFileName(name),
    accountId: accountId.value,
    repoFullName: fullName.value,
    sourceType: 'archive',
    needsAuth: true,
    version: selectedRef.value,
    displayName: `${fullName.value}${basePath.value ? `/${basePath.value}` : ''} @ ${selectedRef.value}`,
  })
}

async function downloadWithBusinessError(entry: RepoContent) {
  await downloadFile(entry)
}

/* 新建 / 编辑 */
const editorVisible = ref(false)
const editorMode = ref<'create' | 'edit'>('create')
const editorSubmitting = ref(false)
const editorError = ref('')
const editorForm = reactive({
  path: '',
  content: '',
  message: '',
  authorName: '',
  authorEmail: '',
  committerName: '',
  committerEmail: '',
})
const uploadInput = ref<HTMLInputElement | null>(null)

function openCreateDialog() {
  if (!isBranchRef.value) {
    ui.warn(t('code.editNeedRef'))
    return
  }
  editorMode.value = 'create'
  editorForm.path = basePath.value ? `${basePath.value}/` : ''
  editorForm.content = ''
  editorForm.message = ''
  editorForm.authorName = ''
  editorForm.authorEmail = ''
  editorForm.committerName = ''
  editorForm.committerEmail = ''
  editorError.value = ''
  editorVisible.value = true
}

function openEditDialog() {
  if (!currentEntry.value) return
  if (!isBranchRef.value) {
    ui.warn(t('code.editBranchHint'))
    return
  }
  if (fileKindValue.value === 'binary') {
    ui.warn(t('code.binaryEditHint'))
    return
  }
  editorMode.value = 'edit'
  editorForm.path = currentEntry.value.path
  editorForm.content = fileKindValue.value === 'image' ? '' : fileText.value
  editorForm.message = ''
  editorForm.authorName = ''
  editorForm.authorEmail = ''
  editorForm.committerName = ''
  editorForm.committerEmail = ''
  editorError.value = ''
  editorVisible.value = true
}

function onUploadFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (file.size > 1024 * 1024) {
    ui.warn(t('code.fileTooLarge', { size: formatBytes(file.size) }))
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    editorForm.content = String(reader.result ?? '')
    if (editorMode.value === 'create' && (!editorForm.path || editorForm.path.endsWith('/'))) {
      editorForm.path = (basePath.value ? `${basePath.value}/` : '') + file.name
    }
  }
  reader.readAsText(file)
}

function buildAuthor(): { name: string; email: string } | undefined {
  const name = editorForm.authorName.trim()
  const email = editorForm.authorEmail.trim()
  if (!name && !email) return undefined
  if (!name || !email) throw new Error(t('code.authorName'))
  return { name, email }
}

function buildCommitter(): { name: string; email: string } | undefined {
  const name = editorForm.committerName.trim()
  const email = editorForm.committerEmail.trim()
  if (!name && !email) return undefined
  if (!name || !email) throw new Error(t('code.committerName'))
  return { name, email }
}

async function submitEditor() {
  if (!accountId.value || editorSubmitting.value) return
  editorError.value = ''
  const path = normalizeRepoPath(editorForm.path)
  if (!path) {
    editorError.value = t('code.pathRequired')
    return
  }
  if (!isSafeRelativePath(path)) {
    editorError.value = t('code.pathPlaceholder')
    return
  }
  if (editorMode.value === 'create' && editorForm.content === '') {
    editorError.value = t('code.contentRequired')
    return
  }
  if (!editorForm.message.trim()) {
    editorError.value = t('code.messageRequired')
    return
  }
  editorSubmitting.value = true
  try {
    const author = buildAuthor()
    const committer = buildCommitter()
    if (editorMode.value === 'create') {
      await createFile(accountId.value, props.owner, props.repoName, path, {
        content: editorForm.content,
        message: editorForm.message.trim(),
        branch: selectedRef.value,
        author,
        committer,
      })
      ui.success(t('code.createSuccess'))
    } else {
      if (!currentEntry.value?.sha) throw new Error(t('error.CONFLICT'))
      await updateFile(accountId.value, props.owner, props.repoName, path, {
        content: editorForm.content,
        message: editorForm.message.trim(),
        branch: selectedRef.value,
        sha: currentEntry.value.sha,
        author,
        committer,
      })
      ui.success(t('code.updateSuccess'))
    }
    await logStore.logOperation({
      module: 'repo',
      action: editorMode.value === 'create' ? 'file.create' : 'file.update',
      result: 'success',
      message: `${editorMode.value === 'create' ? '创建' : '更新'}文件 ${fullName.value}/${path}`,
      accountId: accountId.value,
    })
    editorVisible.value = false
    await invalidateCache(accountId.value, { resource: 'contents', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'commits', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'branches', repoFullName: fullName.value })
    if (editorMode.value === 'create') goQuery({ path: path })
    else await loadPath()
  } catch (err) {
    const apiError = toGiteeApiError(err)
    if (apiError.code === 'CONFLICT' || apiError.code === 'VALIDATION_ERROR' || apiError.status === 409 || apiError.status === 422) {
      editorError.value = `${t('code.shaConflict')}：${t('code.shaConflictHint')}${apiError.message ? `（${apiError.message}）` : ''}`
    } else {
      editorError.value = `${t(`error.${apiError.code}`)}${apiError.message ? `（${apiError.message}）` : ''}`
    }
  } finally {
    editorSubmitting.value = false
  }
}

async function removeCurrentFile() {
  if (!accountId.value || !currentEntry.value) return
  if (!isBranchRef.value) {
    ui.warn(t('code.editBranchHint'))
    return
  }
  let message = ''
  try {
    const result = await ElMessageBox.prompt(t('code.deleteFileConfirm', { path: currentEntry.value.path }), t('code.deleteFileTitle'), {
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
      inputPlaceholder: t('code.commitMessagePlaceholder'),
      inputValidator: (value: string) => (value && value.trim() ? true : t('code.messageRequired')),
      confirmButtonClass: 'el-button--danger',
      type: 'warning',
    })
    message = (result.value || '').trim()
  } catch {
    return
  }
  try {
    await deleteFile(accountId.value, props.owner, props.repoName, currentEntry.value.path, {
      content: '',
      sha: currentEntry.value.sha,
      message,
      branch: selectedRef.value,
    })
    ui.success(t('code.deleteSuccess'))
    await logStore.logOperation({ module: 'repo', action: 'file.delete', result: 'success', message: `删除文件 ${fullName.value}/${currentEntry.value.path}`, accountId: accountId.value })
    const parentPath = basePath.value.split('/').slice(0, -1).join('/')
    await invalidateCache(accountId.value, { resource: 'contents', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'commits', repoFullName: fullName.value })
    await invalidateCache(accountId.value, { resource: 'repo', repoFullName: fullName.value })
    goQuery({ path: parentPath || undefined })
  } catch (err) {
    const apiError = toGiteeApiError(err)
    ui.error(`${t(`error.${apiError.code}`)}${apiError.message ? `：${apiError.message}` : ''}`)
  }
}

/* 文件历史 */
const historyVisible = ref(false)
const historyLoading = ref(false)
const historyCommits = ref<Commit[]>([])
const historyPath = ref('')

async function openHistory() {
  if (!accountId.value || !currentEntry.value) return
  historyPath.value = currentEntry.value.path
  historyVisible.value = true
  historyLoading.value = true
  historyCommits.value = []
  try {
    const result = await fetchCommits(accountId.value, props.owner, props.repoName, { sha: selectedRef.value, path: currentEntry.value.path, page: 1, perPage: 30 })
    historyCommits.value = result.items
  } catch (err) {
    ui.error(toGiteeApiError(err).message)
  } finally {
    historyLoading.value = false
  }
}

function openHistoryCommit(sha: string) {
  historyVisible.value = false
  void router.push({ path: route.path, query: { tab: 'commits', sha, path: historyPath.value } })
}

function iconFor(item: RepoContent) {
  if (item.type === 'dir') return Folder
  if (fileKind(item.name) === 'image') return Picture
  return Document
}

function fileSizeLabel(size?: number): string {
  return size !== undefined ? formatBytes(size) : t('code.noCommitInfo')
}

/* 目录列表：大目录筛选 + 分批渲染，避免移动端长列表与上千 DOM 节点 */
const ENTRY_PAGE_SIZE = 100
const entryFilter = ref('')
const visibleEntryCount = ref(ENTRY_PAGE_SIZE)
const showEntryFilter = computed(() => entries.value.length >= 15 || !!entryFilter.value)
const filteredEntries = computed(() => {
  const q = entryFilter.value.trim().toLowerCase()
  if (!q) return entries.value
  return entries.value.filter((item) => item.name.toLowerCase().includes(q) || item.path.toLowerCase().includes(q))
})
const visibleEntries = computed(() => filteredEntries.value.slice(0, visibleEntryCount.value))

function showMoreEntries() {
  visibleEntryCount.value += ENTRY_PAGE_SIZE
}

function onEntryCommand(command: string, item: RepoContent) {
  if (command === 'view') openFile(item)
  else if (command === 'download') void downloadWithBusinessError(item)
  else if (command === 'copy-path') void copyText(item.path)
}

watch(basePath, () => {
  entryFilter.value = ''
  visibleEntryCount.value = ENTRY_PAGE_SIZE
})

watch(entryFilter, () => {
  visibleEntryCount.value = ENTRY_PAGE_SIZE
})

function zoomIn() {
  imageFit.value = false
  imageZoom.value = Math.min(4, +(imageZoom.value + 0.25).toFixed(2))
}
function zoomOut() {
  imageFit.value = false
  imageZoom.value = Math.max(0.25, +(imageZoom.value - 0.25).toFixed(2))
}
function zoomFit() {
  imageFit.value = true
  imageZoom.value = 1
}
function zoomOriginal() {
  imageFit.value = false
  imageZoom.value = 1
}
const imageStyle = computed(() => {
  if (imageFit.value) return { maxWidth: '100%', width: 'auto', height: 'auto' }
  const width = imageNatural.width ? Math.round(imageNatural.width * imageZoom.value) : undefined
  return { maxWidth: 'none', width: width ? `${width}px` : `${imageZoom.value * 100}%`, height: 'auto' }
})
function onImageLoad(event: Event) {
  const img = event.target as HTMLImageElement
  imageNatural.width = img.naturalWidth
  imageNatural.height = img.naturalHeight
}

async function refresh() {
  await loadRefs()
  await loadPath()
}

watch(
  () => [route.query.ref, route.query.path, props.owner, props.repoName] as const,
  ([refValue, pathValue], old) => {
    const nextRef = String(refValue || props.repoInfo.defaultBranch || 'master')
    const changed = !old || String(old[0] ?? '') !== String(refValue ?? '') || String(old[1] ?? '') !== String(pathValue ?? '') || old[2] !== props.owner || old[3] !== props.repoName
    if (!changed) return
    if (selectedRef.value !== nextRef) selectedRef.value = nextRef
    void loadPath()
  },
)

watch(
  () => accountStore.currentAccountId,
  () => {
    void refresh()
  },
)

onMounted(async () => {
  selectedRef.value = String(route.query.ref || props.repoInfo.defaultBranch || 'master')
  void fileFavorites.init()
  await loadRefs()
  await loadPath()
  scrollCrumbsToEnd()
})

onBeforeUnmount(clearFileResources)
</script>

<template>
  <div class="gm-flex-col" style="gap: 10px; min-width: 0">
    <div class="gm-card gm-code-nav">
      <div class="gm-flex-wrap gm-flex" style="align-items: center; gap: 4px 8px">
        <el-select
          :model-value="selectedRef"
          size="small"
          filterable
          :loading="refsLoading"
          :placeholder="t('code.selectorPlaceholder')"
          :aria-label="t('code.currentRef')"
          :title="t('code.currentRef')"
          class="gm-code-ref"
          style="width: 170px; flex: none"
          @update:model-value="setRef"
        >
          <el-option-group :label="t('branchTab.branches')">
            <el-option v-for="b in branches" :key="b.name" :label="b.name" :value="b.name" />
          </el-option-group>
          <el-option-group v-if="tags.length" :label="t('branchTab.tags')">
            <el-option v-for="tag in tags" :key="tag.name" :label="tag.name" :value="tag.name" />
          </el-option-group>
        </el-select>
        <div ref="crumbsRef" class="gm-flex gm-grow gm-code-crumbs" style="align-items: center; gap: 2px; min-width: 160px; flex-wrap: wrap">
          <span class="gm-small gm-tertiary gm-desktop-only" style="flex: none; margin-right: 2px">{{ t('code.enterPath') }}：</span>
          <button class="gm-link-btn gm-small" style="flex: none" @click="openDir('')">{{ t('code.root') }}</button>
          <template v-for="crumb in breadcrumbs" :key="crumb.path">
            <span class="gm-tertiary">/</span>
            <button class="gm-link-btn gm-small gm-break" @click="openDir(crumb.path)">{{ crumb.name }}</button>
          </template>
        </div>
        <div class="gm-flex-wrap gm-flex gm-code-nav-actions" style="align-items: center">
          <el-button v-if="!isFileView && basePath" size="small" @click="togglePathFavorite(basePath, 'dir', breadcrumbs[breadcrumbs.length - 1]?.name || basePath.split('/').pop())">
            <el-icon><component :is="isPathFavorite(basePath) ? StarFilled : Star" /></el-icon>
            <span>{{ isPathFavorite(basePath) ? t('code.unfavorite') : t('code.favoriteFolder') }}</span>
          </el-button>
          <el-button size="small" :loading="loading" @click="refresh"><el-icon><Refresh /></el-icon></el-button>
          <el-button v-if="!isFileView && canWrite" size="small" type="primary" @click="openCreateDialog"><el-icon><Plus /></el-icon><span>{{ t('code.newFile') }}</span></el-button>
          <el-button size="small" @click="downloadDirectory"><el-icon><Download /></el-icon><span>{{ t('code.downloadDir') }}</span></el-button>
        </div>
        <el-dropdown class="gm-code-nav-more" trigger="click" @command="onNavCommand">
          <el-button size="small" circle :aria-label="t('code.moreActions')" :title="t('code.moreActions')"><el-icon><MoreFilled /></el-icon></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="!isFileView && basePath" command="favorite-dir">
                {{ isPathFavorite(basePath) ? t('code.unfavorite') : t('code.favoriteFolder') }}
              </el-dropdown-item>
              <el-dropdown-item command="refresh">{{ t('common.refresh') }}</el-dropdown-item>
              <el-dropdown-item v-if="!isFileView && canWrite" command="new-file">{{ t('code.newFile') }}</el-dropdown-item>
              <el-dropdown-item command="download-dir">{{ t('code.downloadDir') }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
      <div v-if="latestCommit" class="gm-small gm-muted gm-flex-wrap gm-flex gm-latest-commit" style="gap: 4px 10px; margin-top: 4px">
        <span class="gm-chip">{{ t('code.latestCommitAtPath') }}</span>
        <span class="gm-mono">{{ shortSha(latestCommit.sha) }}</span>
        <span class="gm-ellipsis" style="max-width: 420px">{{ latestCommit.message.split('\n')[0] }}</span>
        <span>{{ latestCommit.authorName }}</span>
        <span>{{ formatRelative(latestCommit.authoredAt, settingsStore.locale) }}</span>
      </div>
      <div v-if="!isBranchRef" class="gm-alert-banner gm-mt-8">
        <el-icon><Warning /></el-icon>{{ t('code.editBranchHint') }}
      </div>
    </div>

    <div class="gm-card gm-code-content" style="min-width: 0">
      <div v-if="repoFavorites.length" class="gm-fav-bar gm-mb-8">
        <span class="gm-small gm-tertiary gm-flex gm-fav-bar-label" style="align-items: center; gap: 4px"><el-icon><StarFilled /></el-icon>{{ t('code.favoritesQuickAccess') }}</span>
        <span v-for="fav in repoFavorites" :key="fav.id" class="gm-fav-chip">
          <button type="button" class="gm-link-btn gm-small gm-fav-open" :title="fav.path" @click="openFavorite(fav)">
            <el-icon><component :is="fav.kind === 'dir' ? Folder : Document" /></el-icon>
            <span>{{ fav.name }}</span>
            <span v-if="fav.ref && fav.ref !== repoInfo.defaultBranch" class="gm-chip">{{ fav.ref }}</span>
          </button>
          <button type="button" class="gm-fav-remove" :aria-label="`${t('code.unfavorite')} ${fav.name}`" :title="t('code.unfavorite')" @click="removeFavorite(fav)">
            <el-icon><Close /></el-icon>
          </button>
        </span>
      </div>
      <StateBlock :loading="loading" :error="error" :error-code="errorCode" @retry="loadPath">
        <!-- 文件视图 -->
        <template v-if="isFileView && currentEntry">
          <div class="gm-file-head gm-mb-8">
            <div class="gm-file-head-main">
              <el-button class="gm-file-back" size="small" :aria-label="t('code.parentDir')" :title="t('code.parentDir')" @click="goUp"><el-icon><ArrowLeft /></el-icon><span class="gm-file-btn-text">{{ t('code.parentDir') }}</span></el-button>
              <el-icon class="gm-file-head-icon"><component :is="iconFor(currentEntry)" /></el-icon>
              <span class="gm-file-head-path gm-mono" :title="currentEntry.path">{{ currentEntry.path }}</span>
              <span class="gm-small gm-tertiary gm-file-head-meta">
                {{ currentEntry.size !== undefined ? formatBytes(currentEntry.size) : t('common.noData') }}
                <template v-if="currentEntry.sha"> · <span class="gm-mono">{{ shortSha(currentEntry.sha) }}</span></template>
              </span>
              <div v-if="isMarkdownFile || isHtmlFile" class="gm-segmented gm-md-toggle-mobile" role="group" :aria-label="isHtmlFile ? t('code.htmlViewMode') : t('code.mdViewMode')">
                <button type="button" :class="{ active: mdViewMode === 'preview' }" :aria-pressed="mdViewMode === 'preview'" @click="mdViewMode = 'preview'">
                  {{ t('code.mdPreview') }}
                </button>
                <button type="button" :class="{ active: mdViewMode === 'source' }" :aria-pressed="mdViewMode === 'source'" @click="mdViewMode = 'source'">
                  {{ t('code.mdSource') }}
                </button>
              </div>
            </div>
            <div class="gm-flex-wrap gm-flex gm-file-head-actions" style="gap: 6px; align-items: center">
              <el-button size="small" @click="togglePathFavorite(currentEntry.path, 'file', currentEntry.name)">
                <el-icon><component :is="isPathFavorite(currentEntry.path) ? StarFilled : Star" /></el-icon>
                <span>{{ isPathFavorite(currentEntry.path) ? t('code.unfavorite') : t('code.favoriteFile') }}</span>
              </el-button>
              <el-button size="small" @click="downloadFile()"><el-icon><Download /></el-icon><span>{{ t('code.download') }}</span></el-button>
              <el-button v-if="canWrite" size="small" :disabled="!isBranchRef" @click="openEditDialog"><el-icon><Edit /></el-icon><span>{{ t('code.edit') }}</span></el-button>
              <el-button v-if="canWrite" size="small" type="danger" plain :disabled="!isBranchRef" @click="removeCurrentFile"><el-icon><Delete /></el-icon><span>{{ t('code.delete') }}</span></el-button>
              <el-button v-if="canInlineFullscreen" size="small" @click="toggleInlineFullscreen">
                <el-icon><FullScreen /></el-icon>
                <span>{{ t('code.fullscreenPreview') }}</span>
              </el-button>
              <el-dropdown trigger="click" @command="onFileCommand">
                <el-button size="small"><el-icon><MoreFilled /></el-icon><span>{{ t('code.moreActions') }}</span></el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="copy-path">{{ t('code.copyPath') }}</el-dropdown-item>
                    <el-dropdown-item command="copy-link" :disabled="!rawFileUrl">{{ t('code.copyLink') }}</el-dropdown-item>
                    <el-dropdown-item command="history" divided>{{ t('code.history') }}</el-dropdown-item>
                    <el-dropdown-item command="open-gitee">{{ t('code.openInGitee') }}</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
            <div class="gm-file-head-mobile">
              <el-button
                size="small"
                circle
                :title="isPathFavorite(currentEntry.path) ? t('code.unfavorite') : t('code.favoriteFile')"
                :aria-label="`${isPathFavorite(currentEntry.path) ? t('code.unfavorite') : t('code.favoriteFile')} ${currentEntry.name}`"
                @click="togglePathFavorite(currentEntry.path, 'file', currentEntry.name)"
              >
                <el-icon><component :is="isPathFavorite(currentEntry.path) ? StarFilled : Star" /></el-icon>
              </el-button>
              <el-dropdown trigger="click" @command="onFileCommand">
                <el-button size="small" circle :aria-label="t('code.moreActions')" :title="t('code.moreActions')"><el-icon><MoreFilled /></el-icon></el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="favorite">{{ isPathFavorite(currentEntry.path) ? t('code.unfavorite') : t('code.favoriteFile') }}</el-dropdown-item>
                    <el-dropdown-item v-if="canInlineFullscreen" command="fullscreen">{{ t('code.fullscreenPreview') }}</el-dropdown-item>
                    <el-dropdown-item command="download">{{ t('code.download') }}</el-dropdown-item>
                    <el-dropdown-item v-if="canWrite" command="edit" :disabled="!isBranchRef">{{ t('code.edit') }}</el-dropdown-item>
                    <el-dropdown-item v-if="canWrite" command="delete" :disabled="!isBranchRef">{{ t('code.delete') }}</el-dropdown-item>
                    <el-dropdown-item command="copy-path" divided>{{ t('code.copyPath') }}</el-dropdown-item>
                    <el-dropdown-item command="copy-link" :disabled="!rawFileUrl">{{ t('code.copyLink') }}</el-dropdown-item>
                    <el-dropdown-item command="history" divided>{{ t('code.history') }}</el-dropdown-item>
                    <el-dropdown-item command="open-gitee">{{ t('code.openInGitee') }}</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>
          </div>

          <div v-if="fileLoading" class="gm-small gm-muted" style="padding: 16px">{{ t('common.loading') }}</div>
          <el-alert v-else-if="fileError" type="error" :closable="false" show-icon :title="`${t(`error.${fileErrorCode || 'UNKNOWN'}`)}：${fileError}`" />
          <div v-else-if="fileTooLarge" class="gm-empty">
            <el-icon class="gm-empty-icon"><Warning /></el-icon>
            <p>{{ t('code.fileTooLarge', { size: formatBytes(currentEntry.size) }) }}</p>
            <div class="gm-flex-wrap gm-flex" style="justify-content: center">
              <el-button type="primary" size="small" @click="downloadFile()">{{ t('code.download') }}</el-button>
              <el-button size="small" @click="openExternalUrl(currentEntry.htmlUrl || `https://gitee.com/${fullName}/blob/${selectedRef}/${currentEntry.path}`)">{{ t('code.openInGitee') }}</el-button>
            </div>
          </div>
          <div v-else-if="fileKindValue === 'image'">
            <div v-if="fileBlobUrl" class="gm-code-view">
              <div class="gm-code-toolbar">
                <span class="gm-small gm-muted">{{ t('code.imageHint') }} {{ imageNatural.width ? `${imageNatural.width}×${imageNatural.height}` : '' }}</span>
                <span style="flex: 1" />
                <el-button size="small" text @click="zoomOut"><el-icon><ZoomOut /></el-icon></el-button>
                <span class="gm-small">{{ imageFit ? t('code.zoomFit') : `${Math.round(imageZoom * 100)}%` }}</span>
                <el-button size="small" text @click="zoomIn"><el-icon><ZoomIn /></el-icon></el-button>
                <el-button size="small" text @click="zoomFit"><el-icon><FullScreen /></el-icon><span>{{ t('code.zoomFit') }}</span></el-button>
                <el-button size="small" text @click="zoomOriginal"><el-icon><ScaleToOriginal /></el-icon><span>{{ t('code.zoomOriginal') }}</span></el-button>
                <el-button size="small" text :title="inlineFullscreen ? t('code.exitFullscreen') : t('code.fullscreenPreview')" :aria-label="inlineFullscreen ? t('code.exitFullscreen') : t('code.fullscreenPreview')" @click="toggleInlineFullscreen">
                  <el-icon><component :is="inlineFullscreen ? Close : FullScreen" /></el-icon>
                </el-button>
              </div>
              <div class="gm-code-image-wrap">
                <img :src="fileBlobUrl" :alt="currentEntry.name" :style="imageStyle" @load="onImageLoad" />
              </div>
            </div>
          </div>
          <div v-else-if="officePreviewKind === 'pdf' && officeBlob" class="gm-code-view gm-office-view">
            <PdfPreview :blob="officeBlob" :filename="currentEntry.name" />
          </div>
          <div v-else-if="officePreviewKind === 'docx' && officeBlob" class="gm-code-view gm-office-view">
            <DocxPreview :blob="officeBlob" :filename="currentEntry.name" />
          </div>
          <div v-else-if="officePreviewKind === 'excel' && officeBlob" class="gm-code-view gm-office-view">
            <SpreadsheetPreview :blob="officeBlob" :filename="currentEntry.name" />
          </div>
          <div v-else-if="officePreviewKind === 'pptx' && officeBlob" class="gm-code-view gm-office-view">
            <PptxPreview :blob="officeBlob" :filename="currentEntry.name" />
          </div>
          <div v-else-if="officePreviewKind === 'doc' && officeBlob" class="gm-code-view gm-office-view">
            <LegacyDocPreview :blob="officeBlob" :filename="currentEntry.name" />
          </div>
          <div v-else-if="fileKindValue === 'binary'">
            <div class="gm-empty">
              <el-icon class="gm-empty-icon"><Document /></el-icon>
              <p>{{ legacyOfficeFile ? t('code.legacyOfficeHint') : t('code.binaryHint') }}</p>
              <el-button type="primary" size="small" @click="downloadFile()">{{ t('code.download') }}</el-button>
            </div>
          </div>
          <template v-else>
            <template v-if="isMarkdownFile || isHtmlFile">
              <div class="gm-flex-wrap gm-flex gm-md-bar gm-mb-8" style="gap: 8px; align-items: center; justify-content: space-between">
                <div class="gm-segmented" role="group" :aria-label="isHtmlFile ? t('code.htmlViewMode') : t('code.mdViewMode')">
                  <button type="button" :class="{ active: mdViewMode === 'preview' }" :aria-pressed="mdViewMode === 'preview'" @click="mdViewMode = 'preview'">
                    {{ t('code.mdPreview') }}
                  </button>
                  <button type="button" :class="{ active: mdViewMode === 'source' }" :aria-pressed="mdViewMode === 'source'" @click="mdViewMode = 'source'">
                    {{ t('code.mdSource') }}
                  </button>
                </div>
                <span class="gm-small gm-tertiary gm-desktop-only">
                  {{ isHtmlFile ? (mdViewMode === 'preview' ? t('code.htmlPreviewHint') : t('code.htmlSourceHint')) : (mdViewMode === 'preview' ? t('code.mdPreviewHint') : t('code.mdSourceHint')) }}
                </span>
              </div>
              <div v-if="mdViewMode === 'preview' && isMarkdownFile" class="gm-md-preview">
                <MarkdownView :source="fileText" :base-url="markdownBaseUrl" :empty-text="t('common.noData')" outline :outline-title="t('common.outline')" />
              </div>
              <HtmlPreview v-else-if="mdViewMode === 'preview' && isHtmlFile" :source="fileText" :base-url="markdownBaseUrl" :dir-path="currentDirPath" :resolve-asset="resolveHtmlAsset" :filename="currentEntry.name" />
              <CodeView v-else :code="fileText" :filename="currentEntry.name" :initial-lines="600" />
            </template>
            <CodeView v-else :code="fileText" :filename="currentEntry.name" :initial-lines="600" />
          </template>
        </template>

        <!-- 目录视图 -->
        <template v-else>
          <div v-if="!entries.length" class="gm-empty">
            <el-icon class="gm-empty-icon"><Folder /></el-icon>
            <p>{{ t('code.emptyDir') }}</p>
          </div>
          <template v-else>
            <div v-if="showEntryFilter" class="gm-dir-tools">
              <el-input v-model="entryFilter" size="small" clearable :placeholder="t('code.filterEntries')" style="max-width: 280px; flex: 1 1 180px">
                <template #prefix><el-icon><Search /></el-icon></template>
              </el-input>
              <span class="gm-small gm-tertiary">{{ t('code.filterCount', { shown: filteredEntries.length, total: entries.length }) }}</span>
            </div>

            <template v-if="filteredEntries.length">
              <div class="gm-dir-list" role="table" :aria-label="t('code.dirListLabel')">
                <div class="gm-dir-row gm-dir-head" role="row">
                  <span role="columnheader">{{ t('code.fileName') }}</span>
                  <span role="columnheader">{{ t('code.fileSize') }}</span>
                  <span role="columnheader">{{ t('code.updatedTime') }}</span>
                  <span role="columnheader" style="text-align: right">{{ t('common.actions') }}</span>
                </div>
                <div v-if="basePath" class="gm-dir-row gm-dir-parent">
                  <button type="button" class="gm-link-btn gm-small gm-dir-parent-btn" @click="goUp">
                    <el-icon><ArrowLeft /></el-icon>
                    <span>{{ t('code.parentDir') }}</span>
                  </button>
                </div>
                <div v-for="item in visibleEntries" :key="item.path" class="gm-dir-row" role="row">
                  <button
                    type="button"
                    class="gm-link-btn gm-dir-name"
                    role="cell"
                    :title="item.name"
                    @click="item.type === 'dir' ? openDir(item.path) : openFile(item)"
                  >
                    <el-icon class="gm-dir-icon" :class="{ 'is-dir': item.type === 'dir' }"><component :is="iconFor(item)" /></el-icon>
                    <span class="gm-dir-label">{{ item.name }}</span>
                  </button>
                  <span class="gm-dir-size gm-small gm-tertiary" role="cell">{{ item.type === 'dir' ? '—' : fileSizeLabel(item.size) }}</span>
                  <span class="gm-dir-updated gm-small gm-tertiary" role="cell">{{ t('code.noCommitInfo') }}</span>
                  <div class="gm-dir-actions">
                    <span class="gm-dir-actions-desktop">
                      <el-button
                        size="small"
                        text
                        :title="isPathFavorite(item.path) ? t('code.unfavorite') : t('code.favorite')"
                        :aria-label="`${isPathFavorite(item.path) ? t('code.unfavorite') : t('code.favorite')} ${item.name}`"
                        @click="togglePathFavorite(item.path, item.type === 'dir' ? 'dir' : 'file', item.name)"
                      >
                        <el-icon><component :is="isPathFavorite(item.path) ? StarFilled : Star" /></el-icon>
                      </el-button>
                      <el-button v-if="item.type !== 'dir'" size="small" text @click="openFile(item)">{{ t('code.viewFile') }}</el-button>
                      <el-button v-if="item.type !== 'dir'" size="small" text @click="downloadWithBusinessError(item)">{{ t('code.download') }}</el-button>
                      <CopyText :text="item.path" icon-only size="small" />
                    </span>
                    <span class="gm-dir-actions-mobile">
                      <el-button
                        size="small"
                        text
                        :title="isPathFavorite(item.path) ? t('code.unfavorite') : t('code.favorite')"
                        :aria-label="`${isPathFavorite(item.path) ? t('code.unfavorite') : t('code.favorite')} ${item.name}`"
                        @click="togglePathFavorite(item.path, item.type === 'dir' ? 'dir' : 'file', item.name)"
                      >
                        <el-icon><component :is="isPathFavorite(item.path) ? StarFilled : Star" /></el-icon>
                      </el-button>
                      <el-dropdown trigger="click" @command="onEntryCommand($event as string, item)">
                        <el-button size="small" text :aria-label="`${t('code.moreActions')} ${item.name}`" :title="t('code.moreActions')">
                          <el-icon><MoreFilled /></el-icon>
                        </el-button>
                        <template #dropdown>
                          <el-dropdown-menu>
                            <el-dropdown-item v-if="item.type !== 'dir'" command="view">{{ t('code.viewFile') }}</el-dropdown-item>
                            <el-dropdown-item v-if="item.type !== 'dir'" command="download">{{ t('code.download') }}</el-dropdown-item>
                            <el-dropdown-item command="copy-path">{{ t('code.copyPath') }}</el-dropdown-item>
                          </el-dropdown-menu>
                        </template>
                      </el-dropdown>
                    </span>
                  </div>
                </div>
              </div>
              <div v-if="visibleEntries.length < filteredEntries.length" class="gm-dir-more">
                <el-button size="small" @click="showMoreEntries">{{ t('code.showMoreEntries', { count: filteredEntries.length - visibleEntries.length }) }}</el-button>
              </div>
            </template>
            <div v-else class="gm-empty">
              <el-icon class="gm-empty-icon"><Folder /></el-icon>
              <p>{{ t('code.filterEmpty') }}</p>
            </div>
            <div class="gm-small gm-tertiary gm-mt-8">{{ t('code.fileCount', { count: entries.filter((i) => i.type !== 'dir').length }) }} · {{ t('code.dirCount', { count: entries.filter((i) => i.type === 'dir').length }) }}</div>
          </template>
        </template>
      </StateBlock>
    </div>

    <!-- 编辑器 -->
    <el-dialog v-model="editorVisible" :title="editorMode === 'create' ? t('code.createFileTitle') : t('code.editFileTitle')" width="760px" :close-on-click-modal="false" top="6vh">
      <el-form label-position="top" @submit.prevent="submitEditor">
        <div class="gm-form-grid">
          <el-form-item :label="t('code.filePath')" required>
            <el-input v-model="editorForm.path" :disabled="editorMode === 'edit'" :placeholder="t('code.filePathPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('code.branch')">
            <el-input :model-value="selectedRef" readonly />
            <div v-if="!isBranchRef" class="gm-small gm-tertiary">{{ t('code.editBranchHint') }}</div>
          </el-form-item>
        </div>
        <el-form-item :label="t('code.content')" required>
          <div class="gm-flex gm-mb-8">
            <input ref="uploadInput" type="file" style="display: none" @change="onUploadFile" />
            <el-button size="small" :disabled="editorMode === 'edit'" @click="uploadInput?.click()"><el-icon><Upload /></el-icon><span>{{ t('code.uploadNewFile') }}</span></el-button>
            <span class="gm-small gm-tertiary">{{ t('code.uploadHint') }}</span>
          </div>
          <el-input v-model="editorForm.content" type="textarea" :rows="12" :placeholder="t('code.contentPlaceholder')" input-style="font-family: var(--gm-font-mono); font-size: 12.5px" />
        </el-form-item>
        <el-form-item :label="t('code.commitMessage')" required>
          <el-input v-model="editorForm.message" :placeholder="t('code.commitMessagePlaceholder')" maxlength="200" />
        </el-form-item>
        <el-collapse>
          <el-collapse-item :title="`${t('code.authorName')} / ${t('code.committerName')}`">
            <div class="gm-form-grid">
              <el-form-item :label="t('code.authorName')"><el-input v-model="editorForm.authorName" /></el-form-item>
              <el-form-item :label="t('code.authorEmail')"><el-input v-model="editorForm.authorEmail" /></el-form-item>
              <el-form-item :label="t('code.committerName')"><el-input v-model="editorForm.committerName" /></el-form-item>
              <el-form-item :label="t('code.committerEmail')"><el-input v-model="editorForm.committerEmail" /></el-form-item>
            </div>
          </el-collapse-item>
        </el-collapse>
        <el-alert v-if="editorError" type="error" :title="editorError" :closable="false" show-icon class="gm-mt-8" />
        <div class="gm-flex gm-mt-12" style="justify-content: flex-end">
          <el-button @click="editorVisible = false">{{ t('common.cancel') }}</el-button>
          <el-button type="primary" :loading="editorSubmitting" native-type="submit">{{ t('common.save') }}</el-button>
        </div>
      </el-form>
    </el-dialog>

    <!-- 文件历史 -->
    <el-dialog v-model="historyVisible" :title="`${t('code.historyTitle')} · ${historyPath}`" width="640px">
      <div v-if="historyLoading" class="gm-small gm-muted">{{ t('common.loading') }}</div>
      <div v-else-if="!historyCommits.length" class="gm-empty">{{ t('code.historyEmpty') }}</div>
      <div v-else class="gm-list">
        <div v-for="commit in historyCommits" :key="commit.sha" class="gm-list-row clickable" style="padding: 8px 10px" role="button" tabindex="0" @click="openHistoryCommit(commit.sha)" @keydown.enter="openHistoryCommit(commit.sha)">
          <div class="gm-grow" style="min-width: 0">
            <div style="font-weight: 500">{{ commit.message.split('\n')[0] }}</div>
            <div class="gm-small gm-muted gm-mt-8">{{ commit.authorName }} · {{ formatDateTime(commit.authoredAt, settingsStore.locale) }}</div>
          </div>
          <span class="gm-mono gm-small gm-tertiary">{{ shortSha(commit.sha) }}</span>
        </div>
      </div>
    </el-dialog>

    <!-- 图片 / Markdown / 文本 全屏预览 -->
    <div v-if="inlineFullscreen && currentEntry && inlinePreviewKind" class="gm-inline-fullscreen" role="dialog" aria-modal="true" :aria-label="currentEntry.name">
      <div class="gm-inline-fs-bar">
        <el-icon class="gm-inline-fs-icon"><component :is="iconFor(currentEntry)" /></el-icon>
        <span class="gm-mono gm-small gm-ellipsis gm-inline-fs-name" :title="currentEntry.path">{{ currentEntry.path }}</span>
        <span class="gm-toolbar-spacer" />
        <div v-if="inlinePreviewKind === 'markdown' || inlinePreviewKind === 'html'" class="gm-segmented" role="group" :aria-label="inlinePreviewKind === 'html' ? t('code.htmlViewMode') : t('code.mdViewMode')">
          <button type="button" :class="{ active: mdViewMode === 'preview' }" :aria-pressed="mdViewMode === 'preview'" @click="mdViewMode = 'preview'">
            {{ t('code.mdPreview') }}
          </button>
          <button type="button" :class="{ active: mdViewMode === 'source' }" :aria-pressed="mdViewMode === 'source'" @click="mdViewMode = 'source'">
            {{ t('code.mdSource') }}
          </button>
        </div>
        <template v-if="inlinePreviewKind === 'image'">
          <el-button size="small" text :aria-label="t('code.zoomOut')" :title="t('code.zoomOut')" @click="zoomOut"><el-icon><ZoomOut /></el-icon></el-button>
          <span class="gm-small gm-inline-fs-zoom">{{ imageFit ? t('code.zoomFit') : `${Math.round(imageZoom * 100)}%` }}</span>
          <el-button size="small" text :aria-label="t('code.zoomIn')" :title="t('code.zoomIn')" @click="zoomIn"><el-icon><ZoomIn /></el-icon></el-button>
          <el-button size="small" text :title="t('code.zoomFit')" :aria-label="t('code.zoomFit')" @click="zoomFit"><el-icon><FullScreen /></el-icon></el-button>
          <el-button size="small" text :title="t('code.zoomOriginal')" :aria-label="t('code.zoomOriginal')" @click="zoomOriginal"><el-icon><ScaleToOriginal /></el-icon></el-button>
        </template>
        <el-button size="small" :aria-label="t('code.exitFullscreen')" :title="t('code.exitFullscreen')" @click="exitInlineFullscreen">
          <el-icon><Close /></el-icon>
          <span class="gm-desktop-only">{{ t('code.exitFullscreen') }}</span>
        </el-button>
      </div>
      <div ref="inlineFsBodyRef" class="gm-inline-fs-body" tabindex="-1">
        <div v-if="inlinePreviewKind === 'image'" class="gm-inline-fs-image">
          <img v-if="fileBlobUrl" :src="fileBlobUrl" :alt="currentEntry.name" :class="{ 'is-fit': imageFit }" :style="imageStyle" @load="onImageLoad" />
        </div>
        <template v-else-if="inlinePreviewKind === 'html' && mdViewMode === 'preview'">
          <HtmlPreview :source="fileText" :base-url="markdownBaseUrl" :dir-path="currentDirPath" :resolve-asset="resolveHtmlAsset" :filename="currentEntry.name" fullscreen />
        </template>
        <template v-else-if="inlinePreviewKind === 'markdown' && mdViewMode === 'preview'">
          <div class="gm-md-preview gm-inline-fs-md">
            <MarkdownView :source="fileText" :base-url="markdownBaseUrl" :empty-text="t('common.noData')" outline :outline-title="t('common.outline')" />
          </div>
        </template>
        <CodeView v-else :code="fileText" :filename="currentEntry.name" :initial-lines="600" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.gm-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0 14px;
}
.gm-code-nav {
  padding: 8px 12px;
}
.gm-code-content {
  padding: 12px;
}
.gm-fav-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  padding-bottom: 2px;
  scrollbar-width: thin;
}
.gm-fav-bar-label {
  flex: none;
  margin-right: 2px;
}
.gm-dir-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.gm-dir-list {
  border: 1px solid var(--gm-border);
  border-radius: var(--gm-radius);
  overflow: hidden;
  background: var(--gm-surface);
}
.gm-dir-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px 112px 200px;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-top: 1px solid var(--gm-border);
}
.gm-dir-list > .gm-dir-row:first-child {
  border-top: none;
}
.gm-dir-head {
  background: var(--gm-surface-2);
  font-size: 12px;
  color: var(--gm-text-tertiary);
  padding: 6px 10px;
}
.gm-dir-parent {
  display: flex;
}
.gm-dir-parent-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.gm-dir-name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  text-align: left;
  color: var(--gm-text);
  font-weight: 500;
}
.gm-dir-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gm-dir-icon {
  flex: none;
  color: var(--gm-text-tertiary);
}
.gm-dir-icon.is-dir {
  color: var(--gm-warning);
}
.gm-dir-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
}
.gm-dir-actions-desktop {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.gm-dir-actions-mobile {
  display: none;
  align-items: center;
}
.gm-dir-more {
  text-align: center;
  padding: 10px 0 0;
}
@media (max-width: 640px) {
  .gm-dir-head {
    display: none;
  }
  .gm-dir-row {
    grid-template-columns: minmax(0, 1fr) auto auto;
    grid-template-areas: "name size actions";
    gap: 6px;
    padding: 8px 10px;
  }
  .gm-dir-row.gm-dir-parent {
    display: flex;
    padding: 7px 10px;
  }
  .gm-dir-name {
    grid-area: name;
  }
  .gm-dir-size {
    grid-area: size;
    white-space: nowrap;
  }
  .gm-dir-updated {
    display: none;
  }
  .gm-dir-actions {
    grid-area: actions;
  }
  .gm-dir-actions-desktop {
    display: none;
  }
  .gm-dir-actions-mobile {
    display: inline-flex;
  }
}
.gm-file-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  flex-wrap: wrap;
}
.gm-file-head-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 280px;
}
.gm-file-head-icon {
  flex: none;
  color: var(--gm-text-secondary);
}
.gm-file-head-path {
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 0 1 auto;
}
.gm-file-head-meta {
  flex: none;
  white-space: nowrap;
}
.gm-code-nav-more,
.gm-file-head-mobile,
.gm-md-toggle-mobile {
  display: none;
}
@media (max-width: 640px) {
  .gm-code-nav {
    padding: 6px 8px;
  }
  .gm-code-nav > .gm-flex-wrap {
    flex-wrap: nowrap;
    gap: 4px;
  }
  .gm-code-ref {
    width: 108px !important;
  }
  .gm-code-crumbs {
    flex-wrap: nowrap !important;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    min-width: 0 !important;
    -webkit-overflow-scrolling: touch;
  }
  .gm-code-crumbs::-webkit-scrollbar {
    display: none;
  }
  .gm-code-crumbs > span {
    flex: none;
  }
  .gm-code-crumbs .gm-link-btn {
    flex: none;
    white-space: nowrap;
  }
  .gm-code-nav-actions {
    display: none !important;
  }
  .gm-code-nav-more {
    display: inline-flex;
    flex: none;
  }
  .gm-latest-commit {
    display: none;
  }
  .gm-code-content {
    padding: 8px;
  }
  .gm-fav-bar {
    margin-bottom: 6px;
  }
  .gm-file-head {
    flex-wrap: nowrap;
    gap: 4px;
    align-items: center;
  }
  .gm-file-head-main {
    flex: 1 1 auto;
    min-width: 0;
    gap: 5px;
    flex-wrap: nowrap;
  }
  .gm-file-back {
    flex: none;
    padding: 4px !important;
  }
  .gm-file-btn-text {
    display: none;
  }
  .gm-file-head-meta {
    display: none;
  }
  .gm-file-head-actions {
    display: none !important;
  }
  .gm-file-head-mobile {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .gm-md-toggle-mobile {
    display: inline-flex;
    flex: none;
  }
  .gm-md-toggle-mobile button {
    padding: 3px 7px;
    font-size: 12px;
  }
  .gm-md-bar {
    display: none !important;
  }
}
/* 图片 / Markdown / 文本 全屏预览层 */
.gm-inline-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2200;
  display: flex;
  flex-direction: column;
  background: var(--gm-bg, var(--gm-surface));
}
.gm-inline-fs-bar {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--gm-border);
  background: var(--gm-surface);
}
.gm-inline-fs-icon {
  flex: none;
  color: var(--gm-text-secondary);
}
.gm-inline-fs-name {
  min-width: 0;
  max-width: 46vw;
}
.gm-inline-fs-zoom {
  min-width: 40px;
  text-align: center;
}
.gm-inline-fs-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 12px 16px;
  outline: none;
}
.gm-inline-fs-image {
  display: flex;
  justify-content: center;
  align-items: flex-start;
  min-height: 100%;
}
.gm-inline-fs-image img {
  border-radius: 4px;
  box-shadow: var(--gm-shadow);
}
.gm-inline-fs-image img.is-fit {
  max-height: calc(100vh - 76px);
}
.gm-inline-fs-md {
  max-height: none !important;
  overflow: visible !important;
  margin: 0 auto;
  max-width: 980px;
}
.gm-inline-fs-body :deep(.gm-code-view) {
  box-shadow: none;
}
.gm-inline-fs-body :deep(.gm-code-body) {
  max-height: none !important;
}
@media (max-width: 640px) {
  .gm-inline-fs-bar {
    padding: 5px 8px;
  }
  .gm-inline-fs-body {
    padding: 8px;
  }
}
.gm-fav-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px 1px 6px;
  border: 1px solid var(--gm-border);
  border-radius: 12px;
  background: var(--gm-surface-2);
  max-width: 100%;
}
.gm-fav-chip .gm-fav-open {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 2px;
  color: var(--gm-text);
  min-width: 0;
}
.gm-fav-chip .gm-fav-open span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}
.gm-fav-remove {
  border: none;
  background: transparent;
  color: var(--gm-text-tertiary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 50%;
  font-size: 12px;
}
.gm-fav-remove:hover {
  color: var(--gm-danger);
  background: var(--gm-surface);
}
</style>
