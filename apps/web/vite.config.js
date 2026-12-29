import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 46380,
    fs: { deny: ['**/.manmu/**', '**/work/**', '**/.env*', '**/.git/**', '**/*.{pem,crt,db,sqlite}'] },
    proxy: { '/api': { target: 'http://127.0.0.1:46381', changeOrigin: false } },
  },
})
