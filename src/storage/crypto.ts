/** Web Crypto 封装：AES-GCM、PBKDF2、SHA-256。所有密钥派生与加解密都在浏览器/Node 本地完成。 */

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function subtle(): SubtleCrypto {
  const c = globalThis.crypto
  if (!c?.subtle) {
    throw new Error('Web Crypto API is not available in this environment')
  }
  return c.subtle
}

export function toBase64(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

export function toHex(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return Array.from(view)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? textEncoder.encode(input) : input
  const digest = await subtle().digest('SHA-256', data as BufferSource)
  return toHex(digest)
}

export async function sha256Base64(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? textEncoder.encode(input) : input
  const digest = await subtle().digest('SHA-256', data as BufferSource)
  return toBase64(digest)
}

/** 计算 OpenSSH 公钥指纹：SHA256(base64 解码后的 blob)，输出 SHA256:xxxx */
export async function sshFingerprint(publicKeyLine: string): Promise<string> {
  const parts = (publicKeyLine || '').trim().split(/\s+/)
  if (parts.length < 2) return ''
  try {
    const blob = fromBase64(parts[1])
    const digest = await subtle().digest('SHA-256', blob as BufferSource)
    const b64 = toBase64(digest).replace(/=+$/, '')
    return `SHA256:${b64}`
  } catch {
    return ''
  }
}

const DEFAULT_BACKUP_ITERATIONS = 210_000
const DEFAULT_SECRET_ITERATIONS = 150_000

export async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations = DEFAULT_BACKUP_ITERATIONS): Promise<CryptoKey> {
  const baseKey = await subtle().importKey('raw', textEncoder.encode(passphrase) as BufferSource, 'PBKDF2', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export interface EncryptedBlob {
  alg: 'AES-GCM'
  kdf: 'PBKDF2-SHA256'
  iterations: number
  salt: string
  iv: string
  ciphertext: string
}

export async function encryptText(plainText: string, passphrase: string, iterations = DEFAULT_BACKUP_ITERATIONS): Promise<EncryptedBlob> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveAesKey(passphrase, salt, iterations)
  const cipher = await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, textEncoder.encode(plainText) as BufferSource)
  return {
    alg: 'AES-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(cipher),
  }
}

export async function decryptText(blob: EncryptedBlob, passphrase: string): Promise<string> {
  if (!blob || blob.alg !== 'AES-GCM' || !blob.salt || !blob.iv || !blob.ciphertext) {
    throw new Error('DECRYPT_INVALID_PAYLOAD')
  }
  const iterations = Number(blob.iterations) || DEFAULT_BACKUP_ITERATIONS
  const key = await deriveAesKey(passphrase, fromBase64(blob.salt), iterations)
  try {
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromBase64(blob.iv) as BufferSource },
      key,
      fromBase64(blob.ciphertext) as BufferSource,
    )
    return textDecoder.decode(plain)
  } catch {
    throw new Error('DECRYPT_FAILED')
  }
}

export interface SecretHash {
  salt: string
  hash: string
  iterations: number
}

/** 应用锁 PIN / 密码哈希（PBKDF2-SHA256），不保存明文 */
export async function hashSecret(secret: string, saltB64?: string, iterations = DEFAULT_SECRET_ITERATIONS): Promise<SecretHash> {
  const salt = saltB64 ? fromBase64(saltB64) : randomBytes(16)
  const baseKey = await subtle().importKey('raw', textEncoder.encode(secret) as BufferSource, 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle().deriveBits({ name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' }, baseKey, 256)
  return { salt: toBase64(salt), hash: toBase64(bits), iterations }
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function verifySecret(secret: string, saltB64: string, hashB64: string, iterations = DEFAULT_SECRET_ITERATIONS): Promise<boolean> {
  if (!saltB64 || !hashB64) return false
  try {
    const result = await hashSecret(secret, saltB64, iterations)
    return constantTimeEqual(result.hash, hashB64)
  } catch {
    return false
  }
}

/* ---------------- 设备密钥（Web 端安全存储用，不可导出的 AES-GCM 密钥） ---------------- */

export async function generateDeviceKey(): Promise<CryptoKey> {
  return subtle().generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export interface RawCipher {
  iv: string
  ciphertext: string
}

export async function encryptWithKey(key: CryptoKey, plainText: string): Promise<RawCipher> {
  const iv = randomBytes(12)
  const cipher = await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, textEncoder.encode(plainText) as BufferSource)
  return { iv: toBase64(iv), ciphertext: toBase64(cipher) }
}

export async function decryptWithKey(key: CryptoKey, payload: RawCipher): Promise<string> {
  const plain = await subtle().decrypt(
    { name: 'AES-GCM', iv: fromBase64(payload.iv) as BufferSource },
    key,
    fromBase64(payload.ciphertext) as BufferSource,
  )
  return textDecoder.decode(plain)
}

export async function importRawAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}
