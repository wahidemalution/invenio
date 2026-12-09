/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

// API_PROXY_TARGET is used only by the optional `web-dev` compose service.
const apiTarget = process.env.API_PROXY_TARGET

export default defineConfig({
  plugins: [tailwindcss()],
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: apiTarget
    ? { host: '0.0.0.0', port: 5173, proxy: { '/api': apiTarget, '/health': apiTarget } }
    : undefined,
  build: {
    sourcemap: false,
    rolldownOptions: {
      onwarn(warning, report) {
        const clientDirective = warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('"use client"')
        if (!clientDirective) report(warning)
      }
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    pool: 'threads',
    maxWorkers: 2
  }
})
