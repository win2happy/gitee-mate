import * as CFB from 'cfb'

/**
 * 旧版 Word（.doc，Word 97-2003 OLE 复合文档）文本提取：
 * - 使用 cfb 解析 OLE 复合文档，读取 WordDocument 与 0Table/1Table 流；
 * - 读取 FIB 中的 fcClx/lcbClx 定位片段表（Clx / PlcPcd），按 CP 顺序拼接文本；
 * - 支持 UTF-16LE 与压缩 CP1252 片段，清理字段指令、表格标记等控制字符；
 * - 对 RTF、HTML 或纯文本内容的 .doc 提供兜底文本提取。
 * 全部在本地完成，不依赖任何 Office 服务。
 */

export interface LegacyDocExtractResult {
  text: string
  truncated: boolean
  /** 实际命中的读取方式，便于界面提示与排查 */
  format: 'doc' | 'rtf' | 'html' | 'text'
}

const MAX_CHARS = 200_000
const MAX_FILE_BYTES = 30 * 1024 * 1024

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

const CP1252_MAP: Record<number, string> = {
  0x80: '\u20ac', 0x82: '\u201a', 0x83: '\u0192', 0x84: '\u201e', 0x85: '\u2026', 0x86: '\u2020', 0x87: '\u2021',
  0x88: '\u02c6', 0x89: '\u2030', 0x8a: '\u0160', 0x8b: '\u2039', 0x8c: '\u0152', 0x8e: '\u017d',
  0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201c', 0x94: '\u201d', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014',
  0x98: '\u02dc', 0x99: '\u2122', 0x9a: '\u0161', 0x9b: '\u203a', 0x9c: '\u0153', 0x9e: '\u017e', 0x9f: '\u0178',
}

function startsWithBytes(data: Uint8Array, bytes: number[]): boolean {
  if (data.length < bytes.length) return false
  for (let i = 0; i < bytes.length; i++) if (data[i] !== bytes[i]) return false
  return true
}

function decodeChunk(data: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding).decode(data)
  } catch {
    let out = ''
    for (const byte of data) out += String.fromCharCode(byte)
    return out
  }
}

function decodeCp1252(bytes: Uint8Array): string {
  try {
    return new TextDecoder('windows-1252').decode(bytes)
  } catch {
    let out = ''
    for (const byte of bytes) out += CP1252_MAP[byte] ?? String.fromCharCode(byte)
    return out
  }
}

function asUint8Array(content: unknown): Uint8Array {
  if (content instanceof Uint8Array) return content
  if (content instanceof ArrayBuffer) return new Uint8Array(content)
  if (ArrayBuffer.isView(content)) return new Uint8Array(content.buffer, content.byteOffset, content.byteLength)
  if (Array.isArray(content)) return Uint8Array.from(content as number[])
  return new Uint8Array(0)
}

/** 清理 Word 二进制文本中的控制标记，输出易读文本 */
export function cleanWordText(raw: string): string {
  let text = raw
    .replace(/\x02|\x05|\x08|\x1f/g, '')
    .replace(/\x07/g, '\t')
    .replace(/[\x0a\x0b\x0c\x0d]/g, '\n')
    .replace(/\x1e/g, '\u2011')

  // 去掉域指令（\x13 指令 \x14 结果 \x15），保留域结果并处理简单嵌套
  for (let i = 0; i < 20; i++) {
    const next = text.replace(/\x13[^\x13\x14\x15]*\x14?([^\x13\x14\x15]*)\x15/g, '$1')
    if (next === text) break
    text = next
  }
  // 处理未闭合的域代码残留
  text = text.replace(/\x13[^\x13\x14\x15]*(\x14([^\x13\x14\x15]*))?/g, '$2')

  return text
    .replace(/[\x00-\x06\x08\x0e-\x1d]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function readFcAndPieceTable(word: Uint8Array, table: Uint8Array): string {
  const wv = new DataView(word.buffer, word.byteOffset, word.byteLength)
  const tv = new DataView(table.buffer, table.byteOffset, table.byteLength)
  const readU32 = (view: DataView, offset: number): number => {
    if (offset < 0 || offset + 4 > view.byteLength) return 0
    return view.getUint32(offset, true)
  }

  if (wv.byteLength < 0x200) throw new Error('WordDocument stream is too small')
  const magic = wv.getUint16(0, true)
  if (magic !== 0xa5ec) throw new Error('Unsupported Word version or corrupted document')

  const fcClx = readU32(wv, 0x01a2)
  const lcbClx = readU32(wv, 0x01a6)
  const ccpText = readU32(wv, 0x004c)
  const fcMin = readU32(wv, 0x0018)
  const fcMac = readU32(wv, 0x001c)

  const pickCps = (text: string) => (ccpText > 0 && ccpText < text.length ? text.slice(0, ccpText) : text)

  // 无片段表时回退到 fcMin..fcMac 连续文本
  if (!lcbClx || fcClx + lcbClx > table.byteLength) {
    if (fcMac > fcMin && fcMin >= 0 && fcMac <= word.byteLength) {
      const slice = word.subarray(fcMin, fcMac)
      const text = slice.length % 2 === 0 ? decodeChunk(slice, 'utf-16le') : decodeChunk(slice, 'latin1')
      return pickCps(text)
    }
    throw new Error('Cannot locate Word piece table')
  }

  let pos = fcClx
  const end = fcClx + lcbClx
  let pieceTableSize = 0
  let plcStart = -1
  let guard = 0
  while (pos < end && guard++ < 1024) {
    const clxt = table[pos]
    if (clxt === 1) {
      if (pos + 3 > end) break
      const skip = tv.getUint16(pos + 1, true)
      pos += 3 + skip
      continue
    }
    if (clxt === 2) {
      if (pos + 5 > end) break
      pieceTableSize = tv.getUint32(pos + 1, true)
      plcStart = pos + 5
      break
    }
    // 容错：未识别的标记时尝试直接按 Pcdt 解析
    if (pos + 5 <= end) {
      pieceTableSize = tv.getUint32(pos + 1, true)
      plcStart = pos + 5
    }
    break
  }
  if (plcStart < 0 || pieceTableSize < 4) throw new Error('Invalid Word piece table')
  const count = Math.floor((pieceTableSize - 4) / 12)
  if (count <= 0 || plcStart + pieceTableSize > table.byteLength) throw new Error('Empty Word piece table')

  const cpsOffset = plcStart
  const pcdOffset = plcStart + (count + 1) * 4
  let out = ''
  let truncated = false
  for (let i = 0; i < count; i++) {
    const cpStart = tv.getUint32(cpsOffset + i * 4, true)
    const cpEnd = tv.getUint32(cpsOffset + (i + 1) * 4, true)
    const length = cpEnd - cpStart
    if (length <= 0) continue
    const fcRaw = tv.getUint32(pcdOffset + i * 8 + 2, true)
    const compressed = (fcRaw & 0x40000000) !== 0
    let offset: number
    if (compressed) {
      offset = Math.floor((fcRaw & 0x3fffffff) / 2)
    } else {
      offset = fcRaw & 0x3fffffff
    }
    if (offset < 0 || offset >= word.byteLength) continue
    let piece = ''
    if (compressed) {
      const bytes = word.subarray(offset, Math.min(word.byteLength, offset + length))
      piece = decodeCp1252(bytes)
    } else {
      const bytes = word.subarray(offset, Math.min(word.byteLength, offset + length * 2))
      piece = decodeChunk(bytes, 'utf-16le')
    }
    if (out.length + piece.length > MAX_CHARS) {
      out += piece.slice(0, Math.max(0, MAX_CHARS - out.length))
      truncated = true
      break
    }
    out += piece
  }
  return pickCps(out) + (truncated ? '' : '')
}

/** 兜底：从 RTF 中提取纯文本 */
function extractRtfText(bytes: Uint8Array): string {
  let rtf = decodeChunk(bytes, 'utf-8')
  // 跳过字体表、样式表、图片等非正文组
  rtf = rtf.replace(/\{\\\*[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '')
  rtf = rtf.replace(/\\'([0-9a-fA-F]{2})/g, (_m, hex) => {
    const code = parseInt(hex, 16)
    return CP1252_MAP[code] ?? String.fromCharCode(code)
  })
  rtf = rtf.replace(/\\u(-?\d+)\??/g, (_m, n) => {
    let code = Number(n)
    if (code < 0) code += 65536
    return String.fromCharCode(code)
  })
  rtf = rtf.replace(/\\(par|line|sect|page)\b ?/g, '\n')
  rtf = rtf.replace(/\\tab\b ?/g, '\t')
  rtf = rtf.replace(/\\[a-zA-Z]+-?\d* ?/g, '')
  rtf = rtf.replace(/[{}]/g, '')
  return rtf
}

/** 兜底：从 HTML 格式的 .doc 中提取可读文本 */
function extractHtmlText(bytes: Uint8Array): string {
  let html = decodeChunk(bytes, 'utf-8')
  html = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
  return html
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function startsWithText(data: Uint8Array, prefix: string): boolean {
  if (data.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i++) if (data[i] !== prefix.charCodeAt(i)) return false
  return true
}

/**
 * 提取旧版 .doc 文本。
 * 自动识别：OLE Word 二进制、实际为 .docx（ZIP）、RTF、HTML、纯文本。
 * 对于 ZIP 内容抛出 `DOCX_RENAMED`，由调用方交给 docx-preview 渲染。
 */
export function extractLegacyDoc(data: Uint8Array): LegacyDocExtractResult {
  if (data.length === 0) throw new Error('Empty file')
  if (data.length > MAX_FILE_BYTES) throw new Error('File too large for preview')

  if (startsWithBytes(data, CFB_MAGIC)) {
    const container = CFB.read(data, { type: 'array' })
    const wordEntry = CFB.find(container, 'WordDocument')
    if (!wordEntry || !wordEntry.content) throw new Error('Not a Word .doc document')
    const word = asUint8Array(wordEntry.content)
    if (word.length < 0x200) throw new Error('Not a Word .doc document')
    const header = new DataView(word.buffer, word.byteOffset, word.byteLength)
    if (header.getUint16(0, true) !== 0xa5ec) throw new Error('Unsupported Word version')
    const flags = header.getUint16(0x0a, true)
    const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table'
    const tableEntry = CFB.find(container, tableName)
    const table = tableEntry && tableEntry.content ? asUint8Array(tableEntry.content) : new Uint8Array(0)
    let raw: string
    try {
      raw = readFcAndPieceTable(word, table)
    } catch {
      // 回退：按 fcMin/fcMac 读取连续文本
      const fcMin = header.getUint32(0x18, true)
      const fcMac = header.getUint32(0x1c, true)
      if (fcMac > fcMin && fcMac <= word.byteLength) {
        raw = decodeChunk(word.subarray(fcMin, fcMac), 'utf-16le')
      } else {
        throw new Error('Cannot extract text from this .doc file')
      }
    }
    const text = cleanWordText(raw)
    if (!text) throw new Error('No readable text found in this .doc file')
    return { text, truncated: raw.length >= MAX_CHARS, format: 'doc' }
  }

  // 实际为 docx 的 .doc（ZIP 包），交给上层用 docx-preview 渲染
  if (startsWithBytes(data, [0x50, 0x4b, 0x03, 0x04])) {
    const error = new Error('DOCX_RENAMED')
    ;(error as Error & { code?: string }).code = 'DOCX_RENAMED'
    throw error
  }

  // RTF
  if (startsWithText(data, '{\\rtf')) {
    const text = cleanWordText(extractRtfText(data))
    if (text) return { text, truncated: false, format: 'rtf' }
    throw new Error('No readable text found in this RTF file')
  }

  // HTML 格式的 .doc
  const prefix = decodeChunk(data.subarray(0, Math.min(data.length, 2048)), 'latin1').trim().toLowerCase()
  if (prefix.startsWith('<!doctype html') || prefix.startsWith('<html') || prefix.startsWith('<meta') || prefix.startsWith('<head') || prefix.startsWith('<body')) {
    const text = cleanWordText(extractHtmlText(data))
    if (text) return { text, truncated: false, format: 'html' }
    throw new Error('No readable text found in this HTML document')
  }

  // 纯文本
  const rawText = decodeChunk(data.subarray(0, Math.min(data.length, MAX_CHARS * 4)), 'utf-8')
  const suspicious = (rawText.match(/[\u0000-\u0008\u000e-\u001f]/g) ?? []).length
  if (rawText && suspicious / Math.max(1, rawText.length) < 0.02) {
    const text = rawText.replace(/\r\n?/g, '\n').trim()
    if (text) return { text, truncated: data.length > MAX_CHARS * 4, format: 'text' }
  }
  throw new Error('Unrecognized .doc file format')
}
