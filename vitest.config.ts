import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Until the first test lands.
    passWithNoTests: true,
    include: ['server/**/*.test.ts', 'shared/**/*.test.ts', 'src/**/*.test.ts', 'tests/**/*.test.ts'],
  },
});
