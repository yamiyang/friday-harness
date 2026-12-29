import { test, expect } from 'vitest'
import { MemoryStore } from '@friday/memory'
import { journal, replay } from '@friday/runtime'
import type { Scope, Command } from '@friday/protocol'
const id: Scope = { tenant: 'a', workspace: 'w', principal: 'p', session: 's', run: 'x' }
const start: Command = {
  type: 'start',
  user: 'hey',
  limits: { steps: 3, reserve: 10, tokens: 80, context: 700, retries: 1 },
  manifest: { digest: 'v1', versions: {}, tools: [], skills: [] },
}
test('receipts, atomic outbox, ordered scoped replay', () => {
  const db = new MemoryStore()
  const run = journal(db, id)
  expect(run.state().status).toBe('queued')
  db.failNext = true
  expect(() => run.send('begin', start)).toThrow('COMMIT')
  expect(run.history()).toEqual([])
  const receipt = run.send('begin', start)
  expect(receipt.seq).toBe(1)
  expect(run.effect()).toEqual(receipt.fact.changes.pending)
  run.send('take', { type: 'claim' })
  expect(run.send('begin', start)).toEqual(receipt)
  expect(() => run.send('begin', { ...start, user: 'changed' })).toThrow('CONFLICT')
  expect(() => run.send('another', { type: 'claim' }, 1)).toThrow('REVISION')
  const events = run.history()
  expect(replay(id, events)).toEqual(run.state())
  events[0]!.fact.name = 'corrupted'
  expect(run.history()[0]!.fact.name).toBe('model_requested')
  expect(() => replay({ ...id, principal: 'b' }, events)).toThrow('INVALID_LOG')
  expect(() => replay(id, events.slice(1))).toThrow('INVALID_LOG')
  expect(() => replay(id, [{ ...events[0]!, version: 2 as 1 }])).toThrow('INVALID_LOG')
  expect(journal(db, { ...id, tenant: 'other' }).history()).toEqual([])
  expect(() => run.send('', start)).toThrow('COMMAND_ID')
})
test('reject writes without a new event', () => {
  const db = new MemoryStore()
  expect(() => db.commit('k', db.read('k'))).toThrow('REVISION')
})
