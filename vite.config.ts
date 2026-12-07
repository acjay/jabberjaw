import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// The Cloudflare plugin runs the Worker (server/worker.ts) inside Vite's dev server, in
// Cloudflare's own runtime, and builds it alongside the app.
export default defineConfig({
  plugins: [cloudflare()],
});
