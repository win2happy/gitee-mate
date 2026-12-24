import { describe, it, expect } from 'vitest'
import {
  decryptText,
  encryptText,
  encryptWithKey,
  decryptWithKey,
  generateDeviceKey,
  hashSecret,
  sha256Base64,
  sha256Hex,
  sshFingerprint,
  verifySecret,
} from '@/storage/crypto'

describe('Web Crypto 封装', () => {
  it('SHA-256 结果正确', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(await sha256Base64('abc')).toBe('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=')
  })

  it('口令加密可往返，错误口令与篡改会失败', async () => {
    const blob = await encryptText('机密内容 token=abc123', 'correct horse battery staple', 1000)
    expect(blob.alg).toBe('AES-GCM')
    expect(blob.ciphertext).not.toContain('token')
    const plain = await decryptText(blob, 'correct horse battery staple')
    expect(plain).toBe('机密内容 token=abc123')
    await expect(decryptText(blob, 'wrong passphrase')).rejects.toThrow('DECRYPT_FAILED')
    const tampered = { ...blob, ciphertext: blob.ciphertext.slice(0, -4) + 'AAAA' }
    await expect(decryptText(tampered, 'correct horse battery staple')).rejects.toThrow('DECRYPT_FAILED')
    await expect(decryptText({ ...blob, alg: 'none' as any }, 'x')).rejects.toThrow('DECRYPT_INVALID_PAYLOAD')
  })

  it('hashSecret / verifySecret 使用随机盐', async () => {
    const first = await hashSecret('123456', undefined, 1000)
    const second = await hashSecret('123456', undefined, 1000)
    expect(first.salt).not.toBe(second.salt)
    expect(first.hash).not.toBe(second.hash)
    expect(await verifySecret('123456', first.salt, first.hash, 1000)).toBe(true)
    expect(await verifySecret('000000', first.salt, first.hash, 1000)).toBe(false)
    expect(await verifySecret('123456', '', '', 1000)).toBe(false)
  })

  it('设备密钥加解密', async () => {
    const key = await generateDeviceKey()
    const cipher = await encryptWithKey(key, 'device-secret')
    expect(cipher.ciphertext).not.toContain('device-secret')
    expect(await decryptWithKey(key, cipher)).toBe('device-secret')
  })

  it('sshFingerprint 生成 SHA256 指纹', async () => {
    // 固定公钥：ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl test
    const fp = await sshFingerprint('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl test@example')
    expect(fp).toMatch(/^SHA256:[A-Za-z0-9+/]+$/)
    expect(fp.startsWith('SHA256:')).toBe(true)
    expect(await sshFingerprint('not-a-key')).toBe('')
    // 与 Node crypto 计算一致
    const { createHash } = await import('node:crypto')
    const blob = Buffer.from('AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl', 'base64')
    const expected = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
    expect(fp).toBe(expected)
  })
})
