import { defineConfig } from 'vitest/config'

// Every step starts a process, which is slow on Windows CI runners.
export default defineConfig({
  test: {
    include: ['e2e/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
