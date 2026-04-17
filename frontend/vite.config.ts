import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './', // Use relative paths for GitHub Pages
  server: {
    host: 'localhost',
    port: 5173,
    open: false,
    proxy: {
      '/v2': {
        target: 'http://localhost:7350',
        changeOrigin: true,
        secure: false
      }
    }
  }
})
