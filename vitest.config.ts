import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Modules that read the Worker's settings import them from the runtime; tests set them on a stand-in.
  resolve: {
    alias: { 'cloudflare:workers': fileURLToPath(new URL('tests/stubs/cloudflare-workers.ts', import.meta.url)) },
  },
  test: { include: ['server/**/*.test.ts', 'shared/**/*.test.ts', 'src/**/*.test.ts', 'tests/**/*.test.ts'] },
});
