import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The Cloudflare plugin runs the Worker (server/worker.ts) inside Vite's dev server, in
// Cloudflare's own runtime, and builds it alongside the app. The React plugin builds the app's
// components (src/*.tsx).
export default defineConfig({
  plugins: [react(), cloudflare()],

  // Two pages: the app, and the "Read it aloud" page that /api/playground links to.
  environments: {
    client: { build: { rollupOptions: { input: { app: 'index.html', listen: 'listen.html' } } } },
  },
});
