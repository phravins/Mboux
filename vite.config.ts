import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  // While developing, send /api calls to the Mboux server (npm start).
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
