import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// In development Vite proxies to the dev server that scripts/dev.mjs starts (its
// own port and state folder, apart from `pnpm start`); the server allows this
// origin only when started with --dev-origin.
const server = process.env.AGENTHOUSE_DEV_SERVER ?? 'http://127.0.0.1:7358';

/**
 * The font packages name every file twice: as woff2, and as woff for a browser that reads no woff2.
 * The build runs in none of those (the browsers Vite makes it for are years newer), and would carry
 * every woff all the same, half of the page's files: it is given the woff2 alone.
 */
const woff2Only = (): Plugin => ({
  name: 'agenthouse:woff2-only',
  enforce: 'pre',
  transform(code, id) {
    if (!/[\\/]@fontsource[\\/][^?]*\.css(\?|$)/.test(id)) return null;
    return { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\((['"])woff\1\)/g, ''), map: null };
  },
});

export default defineConfig({
  plugins: [woff2Only(), react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: server, changeOrigin: true },
      '/ws': { target: server, changeOrigin: true, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    // Emptying dist is slow on Windows and trips Rolldown's timing report on every build.
    rolldownOptions: { checks: { bundlerTimings: false } },
  },
});
