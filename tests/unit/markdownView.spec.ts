import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import MarkdownView from '@/components/common/MarkdownView.vue'

describe('MarkdownView 相对资源解析', () => {
  it('按 baseUrl 解析相对图片与相对链接，绝对地址保持不变', async () => {
    const wrapper = mount(MarkdownView, {
      props: {
        source: '![图](images/a.png)\n\n[文档](./other.md)\n\n[外链](https://example.com/doc)\n\n![根](/static/b.png)',
        baseUrl: 'https://gitee.com/acme/acme-web/raw/master/docs/',
      },
    })
    await nextTick()
    await nextTick()

    expect(wrapper.find('img[alt="图"]').attributes('src')).toBe('https://gitee.com/acme/acme-web/raw/master/docs/images/a.png')
    expect(wrapper.find('img[alt="根"]').attributes('src')).toBe('https://gitee.com/static/b.png')

    const links = wrapper.findAll('a')
    const docLink = links.find((a) => a.text() === '文档')
    const external = links.find((a) => a.text() === '外链')
    expect(docLink?.attributes('href')).toBe('https://gitee.com/acme/acme-web/blob/master/docs/other.md')
    expect(docLink?.attributes('target')).toBe('_blank')
    expect(external?.attributes('href')).toBe('https://example.com/doc')
    expect(external?.attributes('target')).toBe('_blank')
  })
})
