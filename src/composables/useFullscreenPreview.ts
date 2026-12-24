import { onBeforeUnmount, ref } from 'vue'

/**
 * 预览全屏状态管理：组件根节点加 `.is-fullscreen` 类即可铺满视口（fixed inset:0）。
 * 全屏时锁定 body 滚动，支持 Esc 退出；退出/卸载时自动恢复。
 */
export function useFullscreenPreview(onChange?: (fullscreen: boolean) => void) {
  const isFullscreen = ref(false)
  let previousOverflow = ''
  let locked = false

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && isFullscreen.value) {
      event.preventDefault()
      event.stopPropagation()
      exit()
    }
  }

  function apply(next: boolean) {
    if (typeof document === 'undefined') return
    if (next && !locked) {
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      window.addEventListener('keydown', onKeydown, true)
      locked = true
    } else if (!next && locked) {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeydown, true)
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
