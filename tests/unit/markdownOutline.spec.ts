import { describe, expect, it } from 'vitest'
import { extractMarkdownHeadings } from '@/shared/markdownOutline'

describe('Markdown 标题大纲解析', () => {
  it('提取标题层级并清理行内格式', () => {
    const headings = extractMarkdownHeadings('# 标题 **加粗**\n\n## [链接](https://gitee.com)\n\n### `code` 说明')
    expect(headings).toEqual([
      { level: 1, text: '标题 加粗' },
      { level: 2, text: '链接' },
      { level: 3, text: 'code 说明' },
    ])
  })

  it('跳过 fenced code block 中的 # 注释', () => {
    const headings = extractMarkdownHeadings('# 真实标题\n\n```bash\n# 这不是标题\n```\n\n## 二级标题')
    expect(headings).toEqual([
      { level: 1, text: '真实标题' },
      { level: 2, text: '二级标题' },
    ])
  })

  it('支持 Windows 换行与末尾 # 号', () => {
    const headings = extractMarkdownHeadings('## 第一章 ##\r\n\r\n内容\r\n### 1.1 小节')
    expect(headings).toEqual([
      { level: 2, text: '第一章' },
      { level: 3, text: '1.1 小节' },
    ])
  })
})
