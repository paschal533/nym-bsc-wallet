import { defineConfig } from 'vite';

export default defineConfig({
  root: 'web',
  worker: { format: 'es' },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 20_000, // the Nym SDK carries its WASM inline
    rolldownOptions: { input: { index: 'web/index.html', routes: 'web/routes.html' } },
  },
});
