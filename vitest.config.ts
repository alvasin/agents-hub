import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Tests use real files. They take well under a second alone, but the default 5 seconds
    // are not enough while the pre-push hook runs the build and the e2e tests next to them.
    testTimeout: 20_000,
  },
})
