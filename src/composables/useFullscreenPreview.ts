import { onBeforeUnmount, ref } from 'vue'

/**
 * 预览全屏状态管理：组件根节点加 `.is-fullscreen` 类即可铺满视口（fixed inset:0）。
 * 全屏时锁定 body 滚动，支持 Esc 退出；退出/卸载时自动恢复。
 */
export function useFullscreenPreview(
  onChange?: (fullscreen: boolean) => void,
  /** 可选：全屏时的按键处理，返回 true 表示已消费（自动 preventDefault） */
  onKeydown?: (event: KeyboardEvent) => boolean | void,
) {
  const isFullscreen = ref(false)
  let previousOverflow = ''
  let locked = false

  function isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    if (!el || !el.tagName) return false
    const tag = el.tagName.toLowerCase()
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!isFullscreen.value) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      exit()
      return
    }
    // 输入框（如跳转页码）内不触发翻页快捷键
    if (onKeydown && !isEditableTarget(event.target) && !isEditableTarget(document.activeElement)) {
      const handled = onKeydown(event)
      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
  }

  function apply(next: boolean) {
    if (typeof document === 'undefined') return
    if (next && !locked) {
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      window.addEventListener('keydown', handleKeydown, true)
      locked = true
    } else if (!next && locked) {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeydown, true)
      locked = false
    }
    onChange?.(next)
  }

  function enter() {
    if (isFullscreen.value) return
    isFullscreen.value = true
    apply(true)
  }

  function exit() {
    if (!isFullscreen.value) return
    isFullscreen.value = false
    apply(false)
  }

  function toggle() {
    if (isFullscreen.value) exit()
    else enter()
  }

  onBeforeUnmount(() => {
    if (isFullscreen.value) {
      isFullscreen.value = false
      apply(false)
    }
  })

  return { isFullscreen, enter, exit, toggle }
}
