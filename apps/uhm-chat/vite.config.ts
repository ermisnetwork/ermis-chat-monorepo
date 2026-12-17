import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { mlsRepairCapture } from './dev/mlsRepairCapture';

const projectDir = fileURLToPath(new URL('.', import.meta.url));

// https://vite.dev/config/
export default defineConfig({
  define: {
    'process.env.PKG_VERSION': JSON.stringify('dev'),
  },
  plugins: [
    mlsRepairCapture(),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(projectDir, './src'),
      // Use workspace sources in dev so Vite can hot-reload SDK/UI changes instantly.
      react: path.resolve(projectDir, '../../node_modules/react'),
      'react-dom': path.resolve(projectDir, '../../node_modules/react-dom'),
      '@ermis-network/ermis-chat-react/dist/index.css': path.resolve(
        projectDir,
        '../../packages/ermis-chat-react/src/styles/index.css',
      ),
      '@ermis-network/ermis-chat-react': path.resolve(
        projectDir,
        '../../packages/ermis-chat-react/src/index.ts',
      ),
      '@ermis-network/ermis-chat-sdk/encryption/wasm_worker': path.resolve(
        projectDir,
        '../../packages/ermis-chat-sdk/src/encryption/wasm_worker.ts',
      ),
      '@ermis-network/ermis-chat-sdk/encryption': path.resolve(
        projectDir,
        '../../packages/ermis-chat-sdk/src/encryption/index.ts',
      ),
      '@ermis-network/ermis-chat-sdk': path.resolve(
        projectDir,
        '../../packages/ermis-chat-sdk/src/index.ts',
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    exclude: ['@ermis-network/ermis-chat-react', '@ermis-network/ermis-chat-sdk'],
  },
  worker: {
    format: 'es',
  },
  css: {
    devSourcemap: true,
  },
  server: {
    port: 3001,
    strictPort: true,
    allowedHosts: ['3001uhm.sub2s.live'],
    proxy: {
      '/__bucket': {
        target: 'https://bucket.ermis.network',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/__bucket/, ''),
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            proxyRes.headers['x-ermis-bucket-proxy'] = '1';
          });
        },
      },
    },
    watch: {
      // Prevent HMR full-page reloads caused by tsup --watch rebuilding dist/
      ignored: [
        '**/packages/ermis-chat-sdk/dist/**',
        '**/packages/ermis-chat-react/dist/**',
      ],
    },
  },
  preview: {
    port: 3001,
    allowedHosts: ['3001uhm.sub2s.live'],
    proxy: {
      '/__bucket': {
        target: 'https://bucket.ermis.network',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/__bucket/, ''),
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            proxyRes.headers['x-ermis-bucket-proxy'] = '1';
          });
        },
      },
    },
  },
});
