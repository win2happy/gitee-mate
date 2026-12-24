/// <reference types="vite/client" />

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
