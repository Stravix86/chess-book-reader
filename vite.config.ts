import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The diagram scanner runs in a Web Worker, which hot module replacement never updates:
 * an open tab would keep scanning with the old code (and save those readings under the
 * new scan version). Reload the page instead whenever scanner code changes.
 */
function reloadOnScannerChange(): Plugin {
  return {
    name: 'reload-on-scanner-change',
    handleHotUpdate({ file, server }) {
      if (file.replace(/\\/g, '/').includes('/src/lib/vision/')) {
        server.ws.send({ type: 'full-reload' });
        return [];
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), reloadOnScannerChange()],
  worker: { format: 'es' },
  server: { port: 5173 },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
