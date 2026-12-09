import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// The Cloudflare plugin runs the Worker (server/worker.ts) inside Vite's dev server, in
// Cloudflare's own runtime, and builds it alongside the app.
export default defineConfig({
  plugins: [cloudflare()],

  // Two pages: the app, and the "Read it aloud" page that /api/playground links to.
  environments: { client: { build: { rollupOptions: { input: { app: 'index.html', listen: 'listen.html' } } } } },
});
