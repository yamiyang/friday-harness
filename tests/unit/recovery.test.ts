import { test, expect } from 'vitest'
import { journal, replay, checkpoint } from '@friday/runtime'
import { MemoryStore } from '@friday/memory'
import type { Scope, Command } from '@friday/protocol'
const s: Scope = { tenant: 't', workspace: 'w', principal: 'u', session: 's', run: '1' }
const start: Command = {
  type: 'start',
  user: 'go',
  limits: { steps: 3, reserve: 10, tokens: 80, context: 700, retries: 1 },
  manifest: { digest: 'v1', versions: {}, tools: [], skills: [] },
}
test('expire, fence and resume without sharing mutable state', () => {
  let now = 0
  const db = new MemoryStore(() => now)
  const old = db.acquire(s, 5)
  const a = journal(old, s)
  a.send('1', start)
  expect(() => db.acquire(s, 5)).toThrow('BUSY')
  expect(() => journal(old, { ...s, tenant: 'foreign' }).history()).toThrow('ACCESS')
  now = 5
  expect(() => a.send('2', { type: 'claim' })).toThrow('LEASE')
  const b = journal(db.acquire(s, 5), s)
  expect(() => old.commit('x', db.read('x'))).toThrow('ACCESS')
  expect(() => a.history()).toThrow('LEASE')
  expect(b.state().step).toBe(1)
  const progress: number[] = []
  const off = b.subscribe((e) => {
    progress.push(e.seq)
    e.seq = 0
  })
  b.send('2', { type: 'claim' })
  off()
  b.send('3', { type: 'cancel' })
  expect(progress).toEqual([2])
  expect(b.history()[1]?.seq).toBe(2)
})
test('snapshots may accelerate a compatible log but cannot substitute a foreign state', () => {
  const j = journal(new MemoryStore(), s)
  j.send('start', start)
  const snap = checkpoint(s, j.history())
  expect(snap.seq).toBe(1)
  j.send('claim', { type: 'claim' })
  expect(replay(s, j.history(), snap)).toEqual(j.state())
  for (const incompatible of [
    { ...snap, version: 2 },
    { ...snap, scope: { ...s, run: '2' } },
    { ...snap, seq: 8 },
    { ...snap, manifest: 'missing' },
    { ...snap, state: { ...snap.state, step: 94 } },
  ]) {
    expect(() => replay(s, j.history(), incompatible)).toThrow('SNAPSHOT')
  }
  expect(() => checkpoint(s, [])).toThrow('EMPTY')
})
