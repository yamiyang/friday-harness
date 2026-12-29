import config from './vitest.config.ts'
export default {
  ...config,
  test: { include: ['tests/checks/**/*.test.ts'], allowOnly: false, coverage: { enabled: false } },
}
