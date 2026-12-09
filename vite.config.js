import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [tailwindcss()],
  oxc: { jsx: { runtime: 'automatic' } },
  preview: { allowedHosts: process.env.NUSAOPS_PREVIEW_HOST ? [process.env.NUSAOPS_PREVIEW_HOST] : [] },
  build: {
    rolldownOptions: {
      onwarn(warning, report) {
        const clientDirective = warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('"use client"')
        if (!clientDirective) report(warning)
      }
    }
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } }
})
