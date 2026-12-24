import { describe, it, expect } from 'vitest'
import * as CFB from 'cfb'
import { extractLegacyDoc, cleanWordText } from '@/shared/legacyDoc'

function buildDocPieces(parts: Array<{ text: string; compressed?: boolean }>): Uint8Array {
  const textOffset = 512
  const chunks: Buffer[] = []
  const cps: number[] = [0]
  const pcds: Array<{ fc: number }> = []
  let cp = 0
  for (const part of parts) {
    const offset = textOffset + chunks.reduce((n, b) => n + b.length, 0)
    if (part.compressed) {
      const buf = Buffer.from(part.text, 'latin1')
      chunks.push(buf)
      pcds.push({ fc: (offset * 2) | 0x40000000 })
    } else {
      const buf = Buffer.from(part.text, 'utf16le')
      chunks.push(buf)
      pcds.push({ fc: offset })
    }
    cp += part.text.length
    cps.push(cp)
  }
  const textBuf = Buffer.concat(chunks)
  const word = Buffer.alloc(textOffset + textBuf.length)
  word.writeUInt16LE(0xa5ec, 0)
  word.writeUInt16LE(0x00c1, 2)
  word.writeUInt16LE(0x0200, 0x0a)
  word.writeUInt32LE(textOffset, 0x18)
  word.writeUInt32LE(textOffset + textBuf.length, 0x1c)
  word.writeUInt16LE(14, 0x20)
  word.writeUInt16LE(22, 0x3e)
  word.writeUInt32LE(cp, 0x4c)
  word.writeUInt16LE(93, 0x98)
  const n = parts.length
  const plc = (n + 1) * 4 + n * 8
  const clx = Buffer.alloc(1 + 4 + plc)
  clx.writeUInt8(2, 0)
  clx.writeUInt32LE(plc, 1)
  let pos = 5
  for (const c of cps) {
    clx.writeUInt32LE(c, pos)
    pos += 4
  }
  for (const pcd of pcds) {
    clx.writeUInt16LE(0, pos)
    clx.writeUInt32LE(pcd.fc >>> 0, pos + 2)
    clx.writeUInt16LE(0, pos + 6)
    pos += 8
  }
  word.writeUInt32LE(0, 0x1a2)
  word.writeUInt32LE(clx.length, 0x1a6)
  word.set(textBuf, textOffset)
  const container = CFB.utils.cfb_new()
  CFB.utils.cfb_add(container, 'WordDocument', word)
  CFB.utils.cfb_add(container, '1Table', clx)
  return new Uint8Array(CFB.write(container, { type: 'buffer' }) as Buffer)
}

describe('legacy .doc 文本提取', () => {
  it('解析 UTF-16LE 与 CP1252 混合片段并按顺序拼接', () => {
    const body = '旧版 Word 文档预览测试\r第一段：服务器 10.0.0.8。\r'
    const data = buildDocPieces([
      { text: body, compressed: false },
      { text: 'Annex B: compressed piece (caf\u00e9).\r', compressed: true },
    ])
    const result = extractLegacyDoc(data)
    expect(result.format).toBe('doc')
    expect(result.text).toContain('旧版 Word 文档预览测试')
    expect(result.text).toContain('服务器 10.0.0.8')
    expect(result.text).toContain('Annex B: compressed piece (café).')
    expect(result.text.indexOf('预览测试')).toBeLessThan(result.text.indexOf('Annex B'))
    expect(result.text).not.toContain('\r')
  })

  it('清理域指令与表格/控制标记', () => {
    const cleaned = cleanWordText('开始\x13 HYPERLINK "x" \x14链接文本\x15\x07下一格\r\n\x08结束')
    expect(cleaned).toContain('开始链接文本')
    expect(cleaned).toContain('下一格')
    expect(cleaned).not.toContain('HYPERLINK')
    expect(cleaned).toContain('结束')
  })

  it('兼容实际为 RTF / HTML 的 .doc 文件', () => {
    const rtf = new TextEncoder().encode('{\\rtf1\\ansi 旧版文档\\par Second line}')
    const r = extractLegacyDoc(rtf)
    expect(r.format).toBe('rtf')
    expect(r.text).toContain('旧版文档')
    expect(r.text).toContain('Second line')

    const html = new TextEncoder().encode('<html><body><p>标题</p><script>bad()</script><p>正文</p></body></html>')
    const h = extractLegacyDoc(html)
    expect(h.format).toBe('html')
    expect(h.text).toContain('标题')
    expect(h.text).toContain('正文')
    expect(h.text).not.toContain('bad()')
  })

  it('对无法识别的二进制给出明确错误，对 docx 标记重命名', () => {
    expect(() => extractLegacyDoc(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow()
    let caught: unknown
    try {
      extractLegacyDoc(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))
    } catch (error) {
      caught = error
    }
    expect((caught as { code?: string })?.code).toBe('DOCX_RENAMED')
  })
})
