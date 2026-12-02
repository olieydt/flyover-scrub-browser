import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// connect-src only allows data: (the AAC encoder unpacks its WebAssembly that way),
// so neither the page nor its workers can send anything anywhere.
const CSP = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval' blob:", "worker-src blob:", "connect-src data:", "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:", "img-src 'self' data:", 'media-src blob:', "base-uri 'none'", "form-action 'none'",
].join('; ')

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'csp',
      apply: 'build',
      transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
    },
  ],
  // Prepared at startup: finding these mid-job makes the dev server drop the request or reload the page
  optimizeDeps: { include: ['mediabunny', '@mediabunny/aac-encoder'] },
  worker: { format: 'iife' },
  build: { target: 'es2022', modulePreload: { polyfill: false }, chunkSizeWarningLimit: 4000 },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 120_000 },
})
