import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { buildPptxMediaIndex, pptxImageMimeType, resolvePptxMediaPath } from '@/shared/pptxMedia'

async function makeZip(files: Record<string, string | Uint8Array>): Promise<ArrayBuffer> {
  const zip = new JSZip()
  for (const [path, content] of Object.entries(files)) zip.file(path, content)
  return (await zip.generateAsync({ type: 'arraybuffer' })) as ArrayBuffer
}

describe('pptxMedia', () => {
  it('corrects MIME types for image extensions', () => {
    expect(pptxImageMimeType('ppt/media/image1.PNG')).toBe('image/png')
    expect(pptxImageMimeType('ppt/media/image2.svg')).toBe('image/svg+xml')
    expect(pptxImageMimeType('ppt/media/pic.webp')).toBe('image/webp')
    expect(pptxImageMimeType('ppt/media/media1.mp4')).toBe('')
  })

  it('indexes every image in ppt/media with correct data URLs', async () => {
    const buffer = await makeZip({
      'ppt/media/image1.png': new Uint8Array([1, 2, 3]),
      'ppt/media/image2.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'ppt/media/Picture3.webp': new Uint8Array([4, 5, 6]),
      'ppt/media/media1.mp4': new Uint8Array([7, 8, 9]),
      'ppt/slides/slide1.xml': '<p:sld/>',
    })
    const index = await buildPptxMediaIndex(buffer)
    expect(Object.keys(index.urls).sort()).toEqual(['ppt/media/Picture3.webp', 'ppt/media/image1.png', 'ppt/media/image2.svg'])
    expect(index.urls['ppt/media/image1.png']).toBe('data:image/png;base64,AQID')
    expect(index.urls['ppt/media/image2.svg']).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(index.urls['ppt/media/Picture3.webp']).toMatch(/^data:image\/webp;base64,/)
    expect(index.urls['ppt/media/media1.mp4']).toBeUndefined()
  })

  it('reuses valid library media and re-decodes entries with broken MIME', async () => {
    const buffer = await makeZip({
      'ppt/media/image1.png': new Uint8Array([1, 2, 3]),
      'ppt/media/image2.svg': '<svg/>',
    })
    const index = await buildPptxMediaIndex(buffer, {
      'ppt/media/image1.png': 'data:image/png;base64,REUSED',
      'ppt/media/image2.svg': 'data:image/*;base64,PHN2Zy8+',
    })
    expect(index.urls['ppt/media/image1.png']).toBe('data:image/png;base64,REUSED')
    expect(index.urls['ppt/media/image2.svg']).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(index.urls['ppt/media/image2.svg']).not.toContain('image/*')
  })

  it('converts EMF / WMF vector images through the provided converter', async () => {
    const buffer = await makeZip({
      'ppt/media/image1.emf': new Uint8Array([1, 2, 3]),
      'ppt/media/image2.wmf': new Uint8Array([4, 5, 6]),
      'ppt/media/image3.png': new Uint8Array([7, 8, 9]),
    })
    // 未提供转换器时跳过矢量图，避免生成浏览器无法解码的 data URL
    const without = await buildPptxMediaIndex(buffer)
    expect(without.urls['ppt/media/image1.emf']).toBeUndefined()
    expect(without.urls['ppt/media/image2.wmf']).toBeUndefined()
    expect(without.urls['ppt/media/image3.png']).toBeTruthy()

    const seen: string[] = []
    const withConverter = await buildPptxMediaIndex(buffer, {}, async (bytes, path) => {
      seen.push(`${path}:${bytes.length}`)
      return `data:image/png;base64,CONVERTED_${path.endsWith('.emf') ? 'EMF' : 'WMF'}`
    })
    expect(seen.sort()).toEqual(['ppt/media/image1.emf:3', 'ppt/media/image2.wmf:3'])
    expect(withConverter.urls['ppt/media/image1.emf']).toBe('data:image/png;base64,CONVERTED_EMF')
    expect(withConverter.urls['ppt/media/image2.wmf']).toBe('data:image/png;base64,CONVERTED_WMF')
    expect(resolvePptxMediaPath('../media/image1.emf', withConverter)).toBe('data:image/png;base64,CONVERTED_EMF')
    expect(resolvePptxMediaPath('../media/image3.png', withConverter)).toMatch(/^data:image\/png;base64,/)
  })

  it('indexes media stored beside slides and resolves slide-relative targets', async () => {
    const buffer = await makeZip({
      'ppt/slides/media/image13.png': new Uint8Array([1, 2, 3]),
      'ppt\\slides\\media\\image14.png': new Uint8Array([4, 5, 6]),
      'ppt/slides/slide30.xml': '<p:sld/>',
    })
    const index = await buildPptxMediaIndex(buffer)
    expect(index.urls['ppt/slides/media/image13.png']).toBe('data:image/png;base64,AQID')
    expect(resolvePptxMediaPath('media/image13.png', index)).toBe('data:image/png;base64,AQID')
    expect(resolvePptxMediaPath('image13.png', index)).toBe('data:image/png;base64,AQID')
    expect(resolvePptxMediaPath('../slides/media/image13.png', index)).toBe('data:image/png;base64,AQID')
    expect(resolvePptxMediaPath('media/image14.png', index)).toMatch(/^data:image\/png;base64,/)
  })

  it('resolves every relationship Target style through rels context', async () => {
    const rels = (items: Array<[string, string]>) =>
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items
        .map(([id, target], i) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"${i === 99 ? ' TargetMode="External"' : ''}/>`)
        .join('')}</Relationships>`
    const buffer = await makeZip({
      'ppt/media/abs.png': new Uint8Array([1]),
      'ppt/media/rel.png': new Uint8Array([2]),
      'ppt/media/deep.png': new Uint8Array([3]),
      'ppt/media/IMAGE-UP.PNG': new Uint8Array([4]),
      'ppt/media/图片 1.png': new Uint8Array([5]),
      'ppt/slides/media/local.png': new Uint8Array([6]),
      'ppt/slides/a/pic.png': new Uint8Array([7]),
      'ppt/slides/b/pic.png': new Uint8Array([8]),
      'ppt/slides/_rels/slide1.xml.rels': rels([
        ['rId1', '/ppt/media/abs.png'],
        ['rId2', './media/../media/rel.png'],
        ['rId3', '..\\media\\deep.png'],
        ['rId4', '../media/IMAGE-UP.PNG'],
        ['rId5', '../media/%E5%9B%BE%E7%89%87%201.png'],
        ['rId6', 'media/local.png'],
        ['rId7', 'a/pic.png'],
        ['rId8', 'b/pic.png'],
      ]),
    })
    const index = await buildPptxMediaIndex(buffer)
    const url = (path: string) => index.urls[path]
    expect(resolvePptxMediaPath('/ppt/media/abs.png', index)).toBe(url('ppt/media/abs.png'))
    expect(resolvePptxMediaPath('ppt/media/rel.png', index)).toBe(url('ppt/media/rel.png'))
    expect(resolvePptxMediaPath('..\\media\\deep.png', index)).toBe(url('ppt/media/deep.png'))
    expect(resolvePptxMediaPath('ppt/media/IMAGE-UP.PNG', index)).toBe(url('ppt/media/IMAGE-UP.PNG'))
    expect(resolvePptxMediaPath('ppt/media/图片 1.png', index)).toBe(url('ppt/media/图片 1.png'))
    expect(resolvePptxMediaPath('ppt/media/%E5%9B%BE%E7%89%87%201.png', index)).toBe(url('ppt/media/图片 1.png'))
    // slide 相对路径：media/local.png、a/pic.png、b/pic.png 均按 rels 所在部件目录解析
    expect(resolvePptxMediaPath('media/local.png', index)).toBe(url('ppt/slides/media/local.png'))
    expect(resolvePptxMediaPath('a/pic.png', index)).toBe(url('ppt/slides/a/pic.png'))
    expect(resolvePptxMediaPath('b/pic.png', index)).toBe(url('ppt/slides/b/pic.png'))
  })

  it('resolves relationship targets to zip media paths', async () => {
    const buffer = await makeZip({
      'ppt/media/image1.png': new Uint8Array([1, 2, 3]),
      'ppt/media/Picture2.png': new Uint8Array([4, 5, 6]),
    })
    const index = await buildPptxMediaIndex(buffer)
    const url1 = index.urls['ppt/media/image1.png']
    const url2 = index.urls['ppt/media/Picture2.png']
    for (const raw of ['ppt/media/image1.png', '../media/image1.png', 'media/image1.png', '/ppt/media/image1.png', 'ppt\\media\\image1.png', 'image1.png']) {
      expect(resolvePptxMediaPath(raw, index), raw).toBe(url1)
    }
    expect(resolvePptxMediaPath('../media/Picture2.png', index)).toBe(url2)
    expect(resolvePptxMediaPath('ppt/media/picture2.png', index)).toBe(url2)
    expect(resolvePptxMediaPath('../media/missing.png', index)).toBeUndefined()
    expect(resolvePptxMediaPath(undefined, index)).toBeUndefined()
    expect(resolvePptxMediaPath('', index)).toBeUndefined()
    expect(resolvePptxMediaPath('https://example.com/a.png', index)).toBe('https://example.com/a.png')
    expect(resolvePptxMediaPath('data:image/png;base64,AAAA', index)).toBe('data:image/png;base64,AAAA')
  })
})
