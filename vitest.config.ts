import { defineConfig } from 'vitest/config'
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@friday\/([a-z0-9-]+)$/, replacement: process.cwd() + '/packages/$1/src/index.ts' },
    ],
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    allowOnly: false,
    passWithNoTests: false,
    coverage: {
      enabled: true,
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      reporter: ['text', 'json-summary', 'json'],
      thresholds: { perFile: true, lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
})
