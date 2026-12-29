import { test, expect } from 'vitest'
import { createTestFriday, scriptedModel } from '@friday/testkit'
const model = () => scriptedModel([{ expect: { id: 'model-1', user: 'hi' }, chunks: ['ok'] }])
test('drive a single request, replay is pure', () => {
  const app = createTestFriday({ model: model() })
  const done = app.run('hi')
  expect(done).toMatchObject({ status: 'completed', output: 'ok', used: 1 })
  expect(app.replay()).toEqual(done)
  expect(app.model.calls).toHaveLength(1)
  expect(app.events().map((e) => e.fact.name)).toEqual(['model_requested', 'started', 'completed'])
})
test('no model call before committing intent', () => {
  const app = createTestFriday({ model: model() })
  app.db.failNext = true
  expect(() => app.run('hi')).toThrow('COMMIT')
  expect(app.model.calls).toHaveLength(0)
})
test('bounded retry and failure', () => {
  const app = createTestFriday({
    model: scriptedModel([{ error: 'timeout' }, { error: 'rate_limit' }]),
  })
  expect(app.run('a')).toMatchObject({ status: 'failed', output: 'rate_limit' })
  expect(app.model.calls).toHaveLength(2)
})
