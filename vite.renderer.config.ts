import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  root: 'src/renderer',
  server: {
    host: '127.0.0.1',
    port: 4091,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4090',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://127.0.0.1:4090',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: '../../.vite/renderer/main_window',
    emptyOutDir: true,
  },
});
