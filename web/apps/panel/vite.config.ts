import process from 'node:process';
import { defineConfig } from 'vite';
import { Buffer } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';

// During development, a panel running at the root base path answers /api: the
// one at SBP_API_URL, else the default listener on this host. The proxy keeps
// the browser's Host, so the panel's same-origin checks accept the development
// server's origin.
export default defineConfig({
  server: {
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fileURLToPath(new URL('../../packages/shared/src', import.meta.url)), fileURLToPath(new URL('../../node_modules', import.meta.url)), fileURLToPath(new URL('../../../internal/configuration', import.meta.url)), fileURLToPath(new URL('../../../internal/sing-box-panel/subscription/templates', import.meta.url))] },
    proxy: { '/api': { target: process.env.SBP_API_URL ?? 'http://127.0.0.1:3000' } },
  },
  base: './',
  publicDir: '../../packages/shared/public',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'panel-precompressed-assets',
      apply: 'build',
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          for (const asset of Object.values(bundle)) {
            if (!/\.(?:js|css)$/.test(asset.fileName)) continue;
            const source = asset.type === 'chunk' ? asset.code : asset.source;
            const compressed = gzipSync(source);
            if (compressed.byteLength < Buffer.byteLength(source)) {
              this.emitFile({ type: 'asset', fileName: `${asset.fileName}.gz`, source: compressed });
            }
          }
        },
      },
    },
  ],
  resolve: {
    tsconfigPaths: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    reportCompressedSize: false,
  },
});
