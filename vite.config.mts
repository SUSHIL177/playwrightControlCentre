import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Electron window loads this dev server (http://localhost:5173) while the desktop bridge
 * (LocalBridgeServer) serves the same surface on :17890. Anything the backend owns — the RPC
 * API, the SSE stream, archived Playwright reports and artifact downloads — must be proxied
 * there, otherwise Vite's SPA fallback answers those URLs with index.html and a report link
 * silently re-opens the Control Center.
 */
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_TARGET = process.env.PACC_BRIDGE_URL || 'http://127.0.0.1:17890';
const bridged = (route: string) => ({ [route]: { target: BRIDGE_TARGET, changeOrigin: false } });

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@shared': path.resolve(PROJECT_ROOT, 'src/shared'),
      '@renderer': path.resolve(PROJECT_ROOT, 'src/renderer'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    allowedHosts: ['.e2b.app'],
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
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('recharts') || id.includes('d3-')) return 'vendor-charts';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (
            id.includes('/react/') ||
            id.includes('\\react\\') ||
            id.includes('/react-dom/') ||
            id.includes('\\react-dom\\') ||
            id.includes('/scheduler/') ||
            id.includes('\\scheduler\\')
          ) {
            return 'vendor-react';
          }
        },
      },
    },
  },
});
