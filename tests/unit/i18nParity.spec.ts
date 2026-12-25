import { describe, expect, it } from 'vitest'
import zh from '@/i18n/zh-CN'
import en from '@/i18n/en-US'

function flattenKeys(value: unknown, prefix = '', output = new Set<string>()): Set<string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return output
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (child && typeof child === 'object' && !Array.isArray(child)) flattenKeys(child, path, output)
    else output.add(path)
  }
  return output
}

describe('中英文语言包一致性', () => {
  it('zh-CN 与 en-US 的文案键完全一一对应，避免缺键回退成中文', () => {
    const zhKeys = flattenKeys(zh)
    const enKeys = flattenKeys(en)
    const missingInEn = [...zhKeys].filter((key) => !enKeys.has(key))
    const missingInZh = [...enKeys].filter((key) => !zhKeys.has(key))
    expect(missingInEn).toEqual([])
    expect(missingInZh).toEqual([])
  })
})
