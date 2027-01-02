import { test, expect } from 'vitest'
import { canStart } from '@friday/kernel'
import {
  createBudget,
  DEFAULT_BUDGET_THRESHOLDS,
  validateBudget,
  type BudgetOptions,
} from '@friday/agent'

test.each([
  [3, false],
  [2, true],
  [4, false],
] as const)('used %i', (n, allowed) => expect(canStart(n, 3)).toBe(allowed))

test('validates budget fields and thresholds', () => {
  for (const budget of [
    {},
    { steps: 0, tokens: 0, timeMs: 1 },
    { steps: 5, tokens: 10, timeMs: 2147483647, thresholds: [0.5, 0.9] },
  ] satisfies BudgetOptions[])
    expect(() => validateBudget(budget)).not.toThrow()
  for (const budget of [
    { steps: -1 },
    { steps: 1.5 },
    { steps: Number.NaN },
    { tokens: -1 },
    { tokens: Number.POSITIVE_INFINITY },
    { timeMs: 0 },
    { timeMs: -1 },
    { timeMs: 1.5 },
    { timeMs: 2147483648 },
    { timeMs: Number.NaN },
    { thresholds: 0.5 as never },
    { thresholds: [] },
    { thresholds: [0] },
    { thresholds: [1] },
    { thresholds: [0.8, 0.8] },
    { thresholds: [0.9, 0.8] },
    { thresholds: [Number.NaN] },
    { thresholds: [Number.POSITIVE_INFINITY] },
  ] satisfies BudgetOptions[])
    expect(() => validateBudget(budget)).toThrow('INVALID_BUDGET')
})

test('reminds once per step threshold and combines thresholds crossed together', () => {
  const limits = { steps: 5, tokens: 1000, timeMs: 1000, thresholds: DEFAULT_BUDGET_THRESHOLDS }
  const tracker = createBudget(limits, () => 0)
  expect(tracker.check({ step: 3, used: 0, reserved: 0 }, 'hello')).toBeUndefined()
  const first = tracker.check({ step: 4, used: 0, reserved: 0 }, 'hello')
  expect(first).toContain('Budget reminder: 4 of 5 steps used (80%), 1 remaining.')
  expect(tracker.check({ step: 4, used: 0, reserved: 0 }, 'hello')).toBeUndefined()
  const second = tracker.check({ step: 5, used: 0, reserved: 0 }, 'hello')
  expect(second).toContain('5 of 5 steps used (100%), 0 remaining.')
  expect(tracker.check({ step: 5, used: 0, reserved: 0 }, 'hello')).toBeUndefined()

  const jump = createBudget({ ...limits, steps: 10, thresholds: [0.5, 0.7] }, () => 0)
  const combined = jump.check({ step: 8, used: 0, reserved: 0 }, 'hello')
  expect(combined?.split('\n')).toHaveLength(1)
  expect(combined).toContain('8 of 10 steps used (80%)')
  expect(jump.check({ step: 8, used: 0, reserved: 0 }, 'hello')).toBeUndefined()
  const over = createBudget({ ...limits, steps: 2, thresholds: [0.5] }, () => 0)
  expect(over.check({ step: 9, used: 0, reserved: 0 }, 'hello')).toContain(
    '2 of 2 steps used (100%), 0 remaining.',
  )
})

test('reminds once per token threshold using used plus reserved tokens', () => {
  const tracker = createBudget(
    { steps: 1000, tokens: 8, timeMs: 1000, thresholds: [0.8, 0.9] },
    () => 0,
  )
  expect(tracker.check({ step: 1, used: 3, reserved: 4 }, 'hello')).toContain(
    'Budget reminder: 7 of 8 tokens used or reserved (88%), 1 remaining.',
  )
  expect(tracker.check({ step: 1, used: 3, reserved: 4 }, 'hello')).toBeUndefined()
  expect(tracker.check({ step: 1, used: 4, reserved: 4 }, 'hello')).toContain(
    '8 of 8 tokens used or reserved (100%), 0 remaining.',
  )
  expect(tracker.check({ step: 1, used: 4, reserved: 4 }, 'hello')).toBeUndefined()
})

test('reminds once per time threshold and localizes the message', () => {
  let clock = 1000
  const tracker = createBudget(
    { steps: 1000, tokens: 1000, timeMs: 1000, thresholds: [0.8, 0.9] },
    () => clock,
  )
  expect(tracker.check({ step: 1, used: 0, reserved: 0 }, '你好')).toBeUndefined()
  clock = 1850
  const first = tracker.check({ step: 1, used: 0, reserved: 0 }, '你好')
  expect(first).toContain('预算提醒：本轮时间已用')
  expect(first).toContain('85%')
  expect(tracker.check({ step: 1, used: 0, reserved: 0 }, '你好')).toBeUndefined()
  clock = 1950
  expect(tracker.check({ step: 1, used: 0, reserved: 0 }, 'hello')).toContain(
    'Budget reminder: 0.9 of 1.0 seconds used (95%)',
  )
  expect(tracker.check({ step: 1, used: 0, reserved: 0 }, 'hello')).toBeUndefined()
})

test('combines reminders for budgets crossed on the same request and skips zero limits', () => {
  let clock = 0
  const tracker = createBudget(
    { steps: 5, tokens: 8, timeMs: 1000, thresholds: [0.8] },
    () => clock,
  )
  clock = 900
  const combined = tracker.check({ step: 5, used: 8, reserved: 0 }, 'hello')
  expect(combined?.split('\n')).toHaveLength(3)
  expect(combined).toContain('steps used')
  expect(combined).toContain('tokens used or reserved')
  expect(combined).toContain('seconds used')
  expect(tracker.check({ step: 5, used: 8, reserved: 0 }, 'hello')).toBeUndefined()

  clock = 0
  const zero = createBudget({ steps: 0, tokens: 0, timeMs: 1000, thresholds: [0.1] }, () => clock)
  clock = 200
  expect(zero.check({ step: 5, used: 5, reserved: 0 }, 'hello')).toContain(
    '0.2 of 1.0 seconds used (20%)',
  )
  const capped = createBudget({ steps: 1, tokens: 1, timeMs: 1000, thresholds: [0.5] }, () => 0)
  expect(capped.check({ step: 9, used: 9, reserved: 0 }, 'hello')).toContain('100%')
})
