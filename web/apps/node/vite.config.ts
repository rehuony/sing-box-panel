import process from 'node:process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

// During development, a node's console API answers /api: the one at
// SBP_API_URL, else the default listener on this host.
export default defineConfig({
  server: {
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../../packages/shared/src', import.meta.url)), fileURLToPath(new URL('../../node_modules', import.meta.url))] },
    proxy: { '/api': { target: process.env.SBP_API_URL ?? 'http://127.0.0.1:8000' } },
  },
  base: './',
  publicDir: '../../packages/shared/public',
  plugins: [react(), tailwindcss()],
  resolve: {
    tsconfigPaths: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
