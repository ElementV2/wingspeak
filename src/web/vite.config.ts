import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';
import { DEV_SERVER_PORT } from '../shared/ports.ts';

const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

const pkg = JSON.parse(fs.readFileSync(path.resolve(root, '../../package.json'), 'utf8')) as { version: string };

export default defineConfig({
  root,
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: {
    outDir: path.resolve(root, '../../dist/web'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    port: 5173,
    host: true,
    // Windows + another drive: native file events get lost; polling never misses an edit.
    watch: { usePolling: true, interval: 200 },
    proxy: { '/ws': { target: `ws://localhost:${DEV_SERVER_PORT}`, ws: true } },
  },
});
