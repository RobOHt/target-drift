import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  // Relative base so the same build works at https://roboht.github.io/target-drift/ and locally.
  base: './',
  plugins: [react()],
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: { port: 5191, strictPort: true },
  preview: { port: 4191, strictPort: true },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm'] },
});
