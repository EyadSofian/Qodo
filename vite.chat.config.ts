/**
 * Qodo Chat — the standalone build.
 *
 *   npm run dev:chat     → http://localhost:5175 (API proxied to :3100)
 *   npm run build:chat   → dist-chat/, served by server/chat/standalone.js
 *
 * Same source as the chat inside the workspace (src/chat/), its own Vite root
 * (src/chat/standalone/: index.html → main.tsx, public/). A separate root, not
 * a second HTML file beside the workspace's: Vite's dev server would otherwise
 * answer the workspace's own /chat route with chat.html.
 */
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { entryRecovery } from './vite.entryRecovery';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import chatTailwind from './tailwind.chat.config.js';

const API_PORT = process.env.CHAT_PORT || 3100;

export default defineConfig({
  plugins: [react(), entryRecovery()],
  root: fileURLToPath(new URL('./src/chat/standalone', import.meta.url)),
  publicDir: 'public',
  envDir: fileURLToPath(new URL('.', import.meta.url)),
  css: { postcss: { plugins: [tailwindcss(chatTailwind), autoprefixer()] } },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  server: {
    port: 5175,
    proxy: { '/api': { target: `http://localhost:${API_PORT}`, changeOrigin: true } },
  },
  build: {
    outDir: fileURLToPath(new URL('./dist-chat', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
  },
});
