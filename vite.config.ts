import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The Cloudflare plugin runs the Worker (server/worker.ts) inside Vite's dev server, in
// Cloudflare's own runtime, and builds it alongside the app. The React plugin builds the app's
// components (src/*.tsx).
export default defineConfig({
  plugins: [react(), cloudflare()],

  // Three pages: the app, the "Read it aloud" page that /api/playground links to, and the trip preview.
  environments: {
    client: { build: { rollupOptions: { input: { app: 'index.html', listen: 'listen.html', trip: 'trip.html' } } } },
  },
});
