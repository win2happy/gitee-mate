import { nextTick, watch } from 'vue'

const PREFIX = 'gitee-mate:filters:v1:'

function read<T extends object>(key: string): Partial<T> | null {
  if (typeof localStorage === 'undefined' || !key) return null
  try {
    const raw = localStorage.getItem(`${PREFIX}${key}`)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Partial<T>
  } catch {
    return null
  }
}

/**
 * 按作用域（账号/仓库）记忆筛选与排序状态，切换账号或仓库时自动加载对应记忆。
 * 仅应用到目标对象已有的字段，未提供的字段保持调用方默认值。
 */
export function usePersistentState<T extends object>(key: () => string, target: T, defaults?: () => T, debounceMs = 250) {
  let applying = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function applyFromStorage(): void {
    const storageKey = key()
    if (!storageKey) return
    const saved = read<T>(storageKey)
    applying = true
    if (defaults) Object.assign(target, defaults())
    if (saved) {
      const dest = target as Record<string, unknown>
      for (const field of Object.keys(dest)) {
        if (field in saved) dest[field] = (saved as Record<string, unknown>)[field]
      }
    }
    void nextTick(() => {
      applying = false
    })
  }

  function persist(): void {
    const storageKey = key()
    if (!storageKey) return
    try {
      localStorage.setItem(`${PREFIX}${storageKey}`, JSON.stringify(target))
    } catch {
      // ignore storage failures
    }
  }

  applyFromStorage()

  watch(target, () => {
    if (applying) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(persist, debounceMs)
  }, { deep: true })

  watch(key, () => {
    if (timer) clearTimeout(timer)
    applyFromStorage()
  })

  function reset(): void {
    applying = true
    if (defaults) Object.assign(target, defaults())
    if (timer) clearTimeout(timer)
    try {
      localStorage.removeItem(`${PREFIX}${key()}`)
    } catch {
      // ignore
    }
    void nextTick(() => {
      applying = false
    })
  }

  return { reset, clear: reset }
}
