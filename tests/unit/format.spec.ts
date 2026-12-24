import { describe, it, expect } from 'vitest'
import {
  basename,
  clamp,
  decodeBase64Utf8,
  dirname,
  encodeBase64Utf8,
  extname,
  fileKind,
  formatBytes,
  formatDuration,
  formatEta,
  formatNumber,
  hashString,
  isLightColor,
  languageFromFilename,
  normalizeHexColor,
  shortSha,
  stableStringify,
  truncate,
} from '@/shared/format'

describe('格式化与通用工具', () => {
  it('formatBytes 输出可读大小', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(undefined)).toBe('—')
    expect(formatBytes(-1)).toBe('—')
  })

  it('formatDuration / formatEta', () => {
    expect(formatDuration(500)).toBe('500 ms')
    expect(formatDuration(1500)).toBe('1.5 s')
    expect(formatDuration(65000)).toBe('1m 5s')
    expect(formatEta(0)).toBe('0s')
    expect(formatEta(125)).toBe('2m 5s')
    expect(formatEta(undefined)).toBe('—')
  })

  it('stableStringify 与键顺序无关，hashString 稳定', () => {
    const a = stableStringify({ b: 1, a: { d: 4, c: 3 }, empty: undefined })
    const b = stableStringify({ a: { c: 3, d: 4 }, b: 1 })
    expect(a).toBe(b)
    expect(hashString(a)).toBe(hashString(b))
    expect(hashString('hello')).toMatch(/^[0-9a-f]{8}$/)
  })

  it('Base64 编解码支持中文与 emoji', () => {
    const text = '你好，GiteeMate 🚀\nline2'
    expect(decodeBase64Utf8(encodeBase64Utf8(text))).toBe(text)
  })

  it('路径与文件类型判断', () => {
    expect(basename('src/app/main.ts')).toBe('main.ts')
    expect(dirname('src/app/main.ts')).toBe('src/app')
    expect(extname('README.MD')).toBe('.md')
    expect(fileKind('photo.png')).toBe('image')
    expect(fileKind('archive.zip')).toBe('binary')
    expect(fileKind('main.ts')).toBe('text')
    expect(languageFromFilename('src/App.vue')).toBe('xml')
    expect(languageFromFilename('Dockerfile')).toBe('dockerfile')
  })

  it('颜色工具', () => {
    expect(normalizeHexColor('#abc')).toBe('#aabbcc')
    expect(normalizeHexColor('ff0000')).toBe('#ff0000')
    expect(normalizeHexColor('bad')).toBe('#909399')
    expect(isLightColor('#ffffff')).toBe(true)
    expect(isLightColor('#000000')).toBe(false)
  })

  it('其他小工具', () => {
    expect(shortSha('1234567890abcdef', 7)).toBe('1234567')
    expect(truncate('abcdefghij', 5)).toBe('abcde…')
    expect(clamp(5, 1, 3)).toBe(3)
    expect(formatNumber(12345, 'zh-CN')).not.toBe('—')
    expect(formatNumber(undefined)).toBe('—')
  })
})
