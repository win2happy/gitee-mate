import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 应用版本唯一来源：仓库根目录 version.json
const appVersion = String(
  JSON.parse(readFileSync(resolve(__dirname, 'version.json'), 'utf-8')).version ?? '',
).trim()

// 所有构建/运行期缓存都落在仓库根目录 tmp/ 下，该目录在 .gitignore 中忽略
export default defineConfig({
  base: './',
  cacheDir: resolve(__dirname, 'tmp/vite'),
  plugins: [
    vue(),
    {
      name: 'inject-csp',
      apply: 'build',
      transformIndexHtml(html) {
        const csp = [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "font-src 'self' data:",
          "connect-src 'self' https://gitee.com https://*.gitee.com",
          "worker-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'none'",
          "frame-src 'self' file:",
        ].join('; ')
        return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
      },
    },
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  optimizeDeps: {
    // 该包仅在遇到 EMF/WMF 图片时按需动态加载；预构建会触发依赖缓存重建，直接按原生 ESM 提供
    exclude: ['emf-converter'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-vue': ['vue', 'vue-router', 'pinia', 'vue-i18n'],
          'vendor-ui': ['element-plus', '@element-plus/icons-vue'],
          'vendor-code': ['highlight.js', 'markdown-it', 'dompurify'],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.spec.ts'],
    setupFiles: ['./tests/setup.ts'],
    testTimeout: 20000,
    reporters: ['default'],
  },
})
