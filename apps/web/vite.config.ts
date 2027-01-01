import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/v2': 'http://127.0.0.1:4100',
      '/oauth': 'http://127.0.0.1:4100',
      '/mcp': 'http://127.0.0.1:4100',
      '/.well-known': 'http://127.0.0.1:4100',
      '/health': 'http://127.0.0.1:4100'
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
