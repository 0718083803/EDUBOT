import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Each test file builds its own in-memory database; no shared state.
    pool: 'forks',
  },
});
