/// <reference types="vite/client" />

/** 由 vite.config.ts 从仓库根目录 version.json 注入 */
declare const __APP_VERSION__: string

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

interface Window {
  giteeMateDesktop?: import('./platform/types').DesktopBridge
  giteeMateAndroid?: import('./platform/types').AndroidBridge
}
