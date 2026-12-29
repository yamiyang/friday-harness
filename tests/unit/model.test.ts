import { test, expect } from 'vitest'
import { scriptedModel, VirtualClock } from '@friday/testkit'
const input = {
  id: 'model-1',
  user: 'hello',
  tools: [],
  history: [],
  prompt: 'hello',
  maxOutput: 5,
}
test('strict matching, usage, transient stream and script exhaustion', () => {
  const model = scriptedModel([
    { expect: { user: 'hello', tools: [], id: 'model-1' }, chunks: ['a', 'b'], usage: 2 },
  ])
  expect(() => model.assertConsumed()).toThrow('UNUSED')
  const chunks: string[] = []
  expect(model.call(input, (x) => chunks.push(x))).toEqual({
    reply: { kind: 'text', text: 'ab' },
    usage: 2,
  })
  expect(chunks).toEqual(['a', 'b'])
  model.assertConsumed()
  expect(() => model.call(input)).toThrow('EXHAUSTED')
  expect(() => scriptedModel([{ expect: { user: 'x' }, chunks: [] }]).call(input)).toThrow(
    'MISMATCH',
  )
})
test('virtual time, explicit provider failures, no sleeping', () => {
  const clock = new VirtualClock()
  expect(() => clock.advance(-1)).toThrow('TIME')
  for (const error of ['timeout', 'rate_limit', 'interrupted'] as const) {
    const mock = scriptedModel([{ error, delay: 25 }], clock)
    expect(mock.call(input)).toEqual({ error })
  }
  expect(clock.now).toBe(75)
  const model = scriptedModel([{ chunks: ['hi'] }])
  expect(model.call(input)).toMatchObject({ usage: 1 })
})
