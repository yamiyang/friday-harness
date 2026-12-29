import { test, expect } from 'vitest'
import { canStart } from '@friday/kernel'
test.each([
  [3, false],
  [2, true],
  [4, false],
] as const)('used %i', (n, allowed) => expect(canStart(n, 3)).toBe(allowed))
