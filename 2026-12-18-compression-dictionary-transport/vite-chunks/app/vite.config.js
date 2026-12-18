import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name].[hash:8].js',
        chunkFileNames: ({ name }) =>
          name === 'vendor' ? 'assets/vendor.js' : 'assets/[name].[hash:8].js',
        assetFileNames: 'assets/[name].[hash:8][extname]',
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'vendor'
          if (id.includes('/src/shared/')) return 'shared'
        },
      },
    },
  },
})
