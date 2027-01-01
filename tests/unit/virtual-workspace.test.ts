import { test, expect } from 'vitest'
import { createTestFriday, scriptedModel, MockHands } from '@friday/testkit'
const write = { name: 'fs.write', args: { path: 'file', content: 'new' } }
const read = { name: 'fs.read', args: { path: 'file' } }
test('mock files and environment are private copies', () => {
  const seed = { file: 'old' }
  const a = new MockHands(seed, { ENV: 'a' }),
    b = new MockHands(seed, { ENV: 'b' })
  expect(a.execute(write)).toBe('written:1')
  expect(a.execute(read)).toBe('new')
  expect(b.execute(read)).toBe('old')
  expect(a.execute({ name: 'env.read', args: { key: 'ENV' } })).toBe('a')
  expect(b.execute({ name: 'env.read', args: { key: 'HOME' } })).toBe('NOT_FOUND')
  for (const path of ['/tmp/file', '../file', 'a/../b', 'a\\b', ''])
    expect(a.execute({ ...read, args: { path } })).toBe('INVALID_PATH')
  expect(a.execute({ name: 'test.run', args: {} })).toBe('passed')
  expect(a.execute({ name: 'unknown', args: {} })).toBe('UNKNOWN_TOOL')
})
test('ask, bind exact write, resume, observe result and settle once', () => {
  const app = createTestFriday({
    model: scriptedModel([
      { tool: write },
      { expect: { history: [{ action: write, result: 'written:1' }] }, chunks: ['ok'] },
    ]),
    grants: ['fs.write'],
  })
  expect(app.run('fix').approval).toEqual(write)
  expect(app.hands.calls).toHaveLength(0)
  expect(app.approve('tool-1', write).output).toBe('ok')
  expect(app.hands.calls).toEqual([write])
})
test('recheck live permission even after approval', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  app.run('fix')
  app.revoke('fs.write')
  expect(app.approve('tool-1', write).output).toBe('revoked')
  expect(app.hands.calls).toHaveLength(0)
})
test('unknown or denied tools do not execute', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }, { chunks: ['ok'] }]) })
  const state = app.run('fix')
  expect(state.output).toBe('ok')
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  expect(app.hands.calls).toHaveLength(0)
  const other = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  other.run('fix')
  expect(other.deny('tool-1', write).output).toBe('denied')
})
test('pause before dispatch and cancel queued work', () => {
  const app = createTestFriday({ model: scriptedModel([{ chunks: ['ok'] }]) })
  app.start('go')
  expect(app.pause().status).toBe('paused')
  expect(app.tick()).toBe(false)
  expect(app.resume().output).toBe('ok')
  const x = createTestFriday({ model: scriptedModel([]) })
  x.start('go')
  expect(x.cancel().status).toBe('cancelled')
  expect(x.tick()).toBe(false)
})
test('missing file is a tool observation', () => {
  const app = createTestFriday({
    model: scriptedModel([{ tool: read, usage: 2 }, { chunks: ['missing'] }]),
    grants: ['fs.read'],
  })
  expect(app.run('inspect').history[0]?.result).toBe('NOT_FOUND')
})
test('TestKit exposes the Body trace under both names without granting execution', () => {
  const app = createTestFriday({
    model: scriptedModel([{ tool: read }, { chunks: ['ok'] }]),
    grants: ['fs.read'],
  })
  app.run('go')
  expect(app.body).toEqual(app.hands)
  expect(app.body).not.toHaveProperty('execute')
  expect(app.body.calls).toEqual([read])
})
