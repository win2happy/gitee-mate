import { desktopBridge } from './types'

/** 请求浏览器通知权限；桌面端由主进程系统通知承载，不需要浏览器权限 */
export async function requestNotificationPermission(): Promise<boolean> {
  if (desktopBridge()) return true
  if (typeof Notification === 'undefined') return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  try {
    const result = await Notification.requestPermission()
    return result === 'granted'
  } catch {
    return false
  }
}

export function notificationPermission(): 'granted' | 'denied' | 'default' | 'unsupported' {
  if (desktopBridge()) return 'granted'
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

export async function showDesktopNotification(payload: { title: string; body: string; onClick?: () => void }): Promise<void> {
  const bridge = desktopBridge()
  if (bridge) {
    await bridge.showNotification({ title: payload.title, body: payload.body })
    return
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      const notification = new Notification(payload.title, { body: payload.body, tag: 'gitee-mate' })
      notification.onclick = () => {
        window.focus()
        payload.onClick?.()
        notification.close()
      }
    } catch {
      // 某些环境（如移动 WebView）不支持页面内 Notification，忽略
    }
  }
}

export function onDesktopNotificationClick(listener: (payload: { id?: string }) => void): () => void {
  const bridge = desktopBridge()
  if (!bridge) return () => undefined
  return bridge.onNotificationClick(listener)
}
