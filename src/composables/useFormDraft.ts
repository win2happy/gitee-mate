import { nextTick, onBeforeUnmount, watch } from 'vue'

const PREFIX = 'gitee-mate:draft:v1:'

function readDraft<T extends object>(key: string): Partial<T> | null {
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

function removeDraft(key: string): void {
  if (typeof localStorage === 'undefined' || !key) return
  try {
    localStorage.removeItem(`${PREFIX}${key}`)
  } catch {
    // 隐私模式或配额受限时忽略
  }
}

/**
 * 表单/评论草稿自动保存：按 key 隔离存储到 localStorage，提交成功后由调用方 clear()。
 * 仅恢复当前表单已有字段，避免旧版本残留字段污染表单。
 */
export function useFormDraft<T extends object>(key: () => string, form: T, debounceMs = 350) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let restoring = false
  let baselineJson = JSON.stringify(form)

  /** 记录当前表单为“未修改基线”，与基线一致时不会写入草稿 */
  function markClean(): void {
    baselineJson = JSON.stringify(form)
  }

  function restore(): boolean {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    const storageKey = key()
    const saved = readDraft<T>(storageKey)
    if (!saved) return false
    restoring = true
    const target = form as Record<string, unknown>
    for (const field of Object.keys(target)) {
      if (field in saved) target[field] = (saved as Record<string, unknown>)[field]
    }
    void nextTick(() => {
      timer = setTimeout(() => {
        restoring = false
      }, 0)
    })
    return true
  }

  function saveToKey(storageKey: string): void {
    if (!storageKey) return
    try {
      const current = JSON.stringify(form)
      if (current === baselineJson) {
        removeDraft(storageKey)
        return
      }
      localStorage.setItem(`${PREFIX}${storageKey}`, current)
    } catch {
      // ignore storage failures
    }
  }

  function saveNow(): void {
    saveToKey(key())
  }

  function clear(): void {
    if (timer) clearTimeout(timer)
    timer = undefined
    baselineJson = JSON.stringify(form)
    restoring = true
    removeDraft(key())
    void nextTick(() => {
      restoring = false
    })
  }

  watch(
    () => JSON.stringify(form),
    () => {
      if (restoring) return
      const storageKey = key()
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => saveToKey(storageKey), debounceMs)
    },
  )

  onBeforeUnmount(() => {
    if (timer) {
      clearTimeout(timer)
      saveNow()
    }
  })

  return { restore, clear, saveNow, markClean }
}
