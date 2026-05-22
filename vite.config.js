import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/forum-api': {
        target: 'https://forum.lightchain.ai',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/forum-api/, ''),
      },
    },
  },
})
