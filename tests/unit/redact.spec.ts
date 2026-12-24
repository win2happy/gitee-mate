import { describe, it, expect, afterEach } from 'vitest'
import {
  clearSecrets,
  dedupeFileName,
  isRiskyFile,
  isSafeChildName,
  isSafeRelativePath,
  maskEmail,
  maskToken,
  redactDeep,
  redactString,
  redactUrl,
  registerSecret,
  sanitizeFileName,
} from '@/shared/redact'

afterEach(() => clearSecrets())

describe('脱敏工具', () => {
  it('maskToken 只保留前后各 4 位', () => {
    expect(maskToken('gitee_abcdefghijklmnop')).toBe('gite****mnop')
    expect(maskToken('short')).toBe('****')
    expect(maskToken('')).toBe('')
  })

  it('maskEmail 隐藏用户名中间部分', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@example.com')
    expect(maskEmail('invalid')).toBe('***')
  })

  it('redactString 处理 token、Authorization、私钥与 URL 账号密码', () => {
    const input = [
      'GET https://gitee.com/api/v5/user?access_token=secret123456&page=1',
      'Authorization: Bearer abc.def.ghi',
      'password=hello123',
      'https://user:supersecret@example.com/path',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----',
    ].join('\n')
    const out = redactString(input)
    expect(out).not.toContain('secret123456')
    expect(out).not.toContain('abc.def.ghi')
    expect(out).not.toContain('hello123')
    expect(out).not.toContain('supersecret')
    expect(out).not.toContain('MIIEvQIBADANBg')
    expect(out).toContain('access_token=<redacted>')
    expect(out).toContain('Authorization: <redacted>')
    expect(out).toContain('page=1')
  })

  it('已注册的已知敏感值会按值替换', () => {
    registerSecret('my-super-secret-token-123')
    const out = redactString('request failed with token my-super-secret-token-123 in header')
    expect(out).not.toContain('my-super-secret-token-123')
    expect(out).toContain('my-s****-123')
  })

  it('redactDeep 递归处理对象与数组中的敏感字段', () => {
    const source = {
      token: 'abc',
      nested: { password: 'p@ss', access_token: 'xyz', keep: 'ok' },
      list: [{ secret: 's', message: 'Bearer abcdefgh12345678' }],
      Authorization: 'Bearer zzzzzzzzzzzz',
    }
    const out = redactDeep(source) as any
    expect(out.token).toBe('<redacted>')
    expect(out.nested.password).toBe('<redacted>')
    expect(out.nested.access_token).toBe('<redacted>')
    expect(out.nested.keep).toBe('ok')
    expect(out.list[0].secret).toBe('<redacted>')
    expect(out.list[0].message).not.toContain('abcdefgh12345678')
    expect(out.Authorization).toBe('<redacted>')
  })

  it('redactUrl 保留结构与普通参数、隐藏 access_token', () => {
    const out = redactUrl('https://gitee.com/api/v5/repos/a/b/contents/x?ref=main&access_token=abcdef123456')
    expect(out).toContain('ref=main')
    expect(out).not.toContain('abcdef123456')
    expect(out).toContain('access_token=')
  })

  it('错误邮箱模式会隐藏邮箱', () => {
    const out = redactString('contact alice@example.com', { email: true })
    expect(out).toBe('contact a***@example.com')
  })
})

describe('文件名与路径安全', () => {
  it('sanitizeFileName 防御路径穿越、保留名与非法字符', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd')
    expect(sanitizeFileName('..\\..\\windows\\system32\\cmd.exe')).toBe('cmd.exe')
    expect(sanitizeFileName('report<1>:2?.zip')).toBe('report12.zip')
    expect(sanitizeFileName('CON.txt')).toBe('_CON.txt')
    expect(sanitizeFileName('name...  ')).toBe('name')
    expect(sanitizeFileName('..')).toBe('download.bin')
    expect(sanitizeFileName('   ')).toBe('download.bin')
    const longName = `${'a'.repeat(220)}.tar.gz`
    const result = sanitizeFileName(longName)
    expect(result.length).toBeLessThanOrEqual(180)
    expect(result.endsWith('.gz')).toBe(true)
  })

  it('dedupeFileName 自动追加 (1)、(2)', () => {
    const existing = new Set(['a.zip', 'a (1).zip'])
    expect(dedupeFileName('a.zip', existing)).toBe('a (2).zip')
    expect(dedupeFileName('b.zip', existing)).toBe('b.zip')
  })

  it('isRiskyFile 识别可执行文件与脚本', () => {
    expect(isRiskyFile('setup.exe')).toBe(true)
    expect(isRiskyFile('install.APK')).toBe(true)
    expect(isRiskyFile('run.sh')).toBe(true)
    expect(isRiskyFile('report.pdf')).toBe(false)
    expect(isRiskyFile('noext')).toBe(false)
  })

  it('isSafeRelativePath 禁止绝对路径、盘符与 ..', () => {
    expect(isSafeRelativePath('src/main.ts')).toBe(true)
    expect(isSafeRelativePath('../secret.txt')).toBe(false)
    expect(isSafeRelativePath('/etc/passwd')).toBe(false)
    expect(isSafeRelativePath('C:\\Windows\\win.ini')).toBe(false)
    expect(isSafeRelativePath('a/../b')).toBe(false)
    expect(isSafeRelativePath('')).toBe(false)
    expect(isSafeRelativePath('a\u0000b')).toBe(false)
  })

  it('isSafeChildName 禁止分隔符与 ..', () => {
    expect(isSafeChildName('file.txt')).toBe(true)
    expect(isSafeChildName('../file')).toBe(false)
    expect(isSafeChildName('a/b')).toBe(false)
    expect(isSafeChildName('..')).toBe(false)
  })
})
