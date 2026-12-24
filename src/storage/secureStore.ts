/**
 * 凭据安全存储：
 * - 桌面端：通过 Electron preload 调用主进程 safeStorage（Windows DPAPI 等）加密后写入 userData；
 * - Web 端：IndexedDB 中保存不可导出的 AES-GCM 设备密钥与密文，明文不落盘；
 * - Token 不进入普通 localStorage / Pinia state / 日志。
 */
import {
  decryptWithKey,
  encryptWithKey,
  generateDeviceKey,
  importRawAesKey,
  randomBytes,
  type RawCipher,
} from './crypto'

export interface SecureStoreAdapter {
  readonly backend: 'desktop-safeStorage' | 'android-keystore' | 'web-crypto' | 'memory'
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

interface DesktopSecureBridge {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

function desktopBridge(): DesktopSecureBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = window.giteeMateDesktop
  if (bridge && typeof bridge.secureGet === 'function') {
    return {
      get: (key) => bridge.secureGet(key),
      set: (key, value) => bridge.secureSet(key, value),
      delete: (key) => bridge.secureDelete(key),
      clear: () => bridge.secureClear(),
    }
  }
  return null
}

/* ------------------------------- Web 实现 ------------------------------- */

const WEB_DB_NAME = 'gitee-mate-secrets'
const WEB_STORE = 'kv'
const DEVICE_KEY_ID = 'device-key'

function openSecretDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(WEB_DB_NAME, 1)
    req.onupgradeneeded = () => {
      const database = req.result
      if (!database.objectStoreNames.contains(WEB_STORE)) database.createObjectStore(WEB_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('Failed to open secure storage'))
  })
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const database = await openSecretDb()
  return new Promise((resolve, reject) => {
    const tx = database.transaction(WEB_STORE, 'readonly')
    const req = tx.objectStore(WEB_STORE).get(key)
    req.onsuccess = () => resolve(req.result as T | undefined)
    req.onerror = () => reject(req.error)
    tx.oncomplete = () => database.close()
  })
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const database = await openSecretDb()
  return new Promise((resolve, reject) => {
    const tx = database.transaction(WEB_STORE, 'readwrite')
    tx.objectStore(WEB_STORE).put(value, key)
    tx.oncomplete = () => {
      database.close()
      resolve()
    }
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Secure storage write aborted'))
  })
}

async function idbDelete(key: string): Promise<void> {
  const database = await openSecretDb()
  return new Promise((resolve, reject) => {
    const tx = database.transaction(WEB_STORE, 'readwrite')
    tx.objectStore(WEB_STORE).delete(key)
    tx.oncomplete = () => {
      database.close()
      resolve()
    }
    tx.onerror = () => reject(tx.error)
  })
}

async function idbClear(): Promise<void> {
  const database = await openSecretDb()
  return new Promise((resolve, reject) => {
    const tx = database.transaction(WEB_STORE, 'readwrite')
    tx.objectStore(WEB_STORE).clear()
    tx.oncomplete = () => {
      database.close()
      resolve()
    }
    tx.onerror = () => reject(tx.error)
  })
}

class WebCryptoStore implements SecureStoreAdapter {
  readonly backend = 'web-crypto' as const
  private keyPromise: Promise<CryptoKey> | null = null

  private async getDeviceKey(): Promise<CryptoKey> {
    if (this.keyPromise) return this.keyPromise
    this.keyPromise = (async () => {
      const stored = await idbGet<CryptoKey | Uint8Array>(DEVICE_KEY_ID)
      if (stored instanceof Uint8Array) return importRawAesKey(stored)
      if (stored && typeof stored === 'object' && 'algorithm' in (stored as CryptoKey)) return stored as CryptoKey
      const key = await generateDeviceKey()
      try {
        await idbSet(DEVICE_KEY_ID, key)
        return key
      } catch {
        // 少数浏览器不能结构化克隆 CryptoKey，退回保存原始字节（仍位于 IndexedDB，不进入 localStorage）
        const rawKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
        const exported = new Uint8Array(await crypto.subtle.exportKey('raw', rawKey))
        await idbSet(DEVICE_KEY_ID, exported)
        return rawKey
      }
    })()
    return this.keyPromise
  }

  async get(key: string): Promise<string | null> {
    const record = await idbGet<RawCipher>(`secret:${key}`)
    if (!record) return null
    try {
      return await decryptWithKey(await this.getDeviceKey(), record)
    } catch {
      return null
    }
  }

  async set(key: string, value: string): Promise<void> {
    const cipher = await encryptWithKey(await this.getDeviceKey(), value)
    await idbSet(`secret:${key}`, cipher)
  }

  async delete(key: string): Promise<void> {
    await idbDelete(`secret:${key}`)
  }

  async clear(): Promise<void> {
    await idbClear()
    this.keyPromise = null
  }
}

class DesktopSecureStore implements SecureStoreAdapter {
  readonly backend = 'desktop-safeStorage' as const
  constructor(private bridge: DesktopSecureBridge) {}
  get(key: string) {
    return this.bridge.get(key)
  }
  set(key: string, value: string) {
    return this.bridge.set(key, value)
  }
  delete(key: string) {
    return this.bridge.delete(key)
  }
  clear() {
    return this.bridge.clear()
  }
}

class AndroidSecureStore implements SecureStoreAdapter {
  readonly backend = 'android-keystore' as const
  constructor(private bridge: NonNullable<Window['giteeMateAndroid']>) {}
  async get(key: string) {
    try {
      const value = await this.bridge.secureGet(key)
      return value ?? null
    } catch {
      return null
    }
  }
  async set(key: string, value: string) {
    await this.bridge.secureSet(key, value)
  }
  async delete(key: string) {
    await this.bridge.secureDelete(key)
  }
  async clear() {
    await this.bridge.secureClear()
  }
}

class MemoryStore implements SecureStoreAdapter {
  readonly backend = 'memory' as const
  private map = new Map<string, string>()
  async get(key: string) {
    return this.map.get(key) ?? null
  }
  async set(key: string, value: string) {
    this.map.set(key, value)
  }
  async delete(key: string) {
    this.map.delete(key)
  }
  async clear() {
    this.map.clear()
  }
}

function createStore(): SecureStoreAdapter {
  const bridge = desktopBridge()
  if (bridge) return new DesktopSecureStore(bridge)
  if (typeof window !== 'undefined' && window.giteeMateAndroid && typeof window.giteeMateAndroid.secureGet === 'function') {
    return new AndroidSecureStore(window.giteeMateAndroid)
  }
  if (typeof indexedDB !== 'undefined' && globalThis.crypto?.subtle) return new WebCryptoStore()
  return new MemoryStore()
}

let current: SecureStoreAdapter | null = null

export function getSecureStore(): SecureStoreAdapter {
  if (!current) current = createStore()
  return current
}

/** 测试用：重置存储适配器 */
export function resetSecureStoreForTests(): void {
  current = null
}

export const TOKEN_KEY_PREFIX = 'gitee-mate:token:'
export const SSH_PASSPHRASE_KEY = 'gitee-mate:ssh:passphrase'
export const SSH_KEY_CONTENT_KEY = 'gitee-mate:ssh:key-content'
export const OAUTH_CLIENT_SECRET_KEY = 'gitee-mate:oauth:client-secret'

export function tokenKey(accountId: string): string {
  return `${TOKEN_KEY_PREFIX}${accountId}`
}
