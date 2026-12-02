import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

/**
 * The Electron window loads this dev server (http://localhost:5173) while the desktop bridge
 * (LocalBridgeServer) serves the same surface on :17890. Anything the backend owns — the RPC
 * API, the SSE stream, archived Playwright reports and artifact downloads — must be proxied
 * there, otherwise Vite's SPA fallback answers those URLs with index.html and a report link
 * silently re-opens the Control Center.
 */
const BRIDGE_TARGET = process.env.PACC_BRIDGE_URL || 'http://127.0.0.1:17890';
const bridged = (path: string) => ({ [path]: { target: BRIDGE_TARGET, changeOrigin: false } });

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      ...bridged('/api'),
      ...bridged('/reports'),
      ...bridged('/artifacts-file'),
      ...bridged('/healthz'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
