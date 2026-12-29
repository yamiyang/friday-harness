import { test, expect } from 'vitest'
import { virtualCluster, scriptedModel } from '@friday/testkit'
import { skillResource } from '@friday/harness'
const scope = { tenant: 'a', workspace: 'w', principal: 'owner', session: 's', run: '1' }
const write = { name: 'fs.write', args: { path: 'file', content: 'fixed' } }
const grant = ['fs.write']
test('snapshot transfer, stale worker and scope validation', () => {
  const cluster = virtualCluster()
  const doc = '---\nname: fix\ndescription: fix\n---\nfix it'
  cluster.registry.publish({}, skillResource('1', doc, {}))
  const a = cluster.open(scope, {
    model: scriptedModel([{ tool: write }, { chunks: ['done'] }]),
    grants: [...grant, 'skill.fix'],
  })
  expect(a.run('fix').approval).toEqual(write)
  a.checkpoint()
  cluster.registry.publish({}, skillResource('2', doc, {}))
  expect(() => cluster.open(scope, { model: scriptedModel([]) })).toThrow('DUPLICATE')
  for (const change of [{ tenant: 'b' }, { workspace: 'other' }, { principal: 'x' }]) {
    expect(() => cluster.recover({ ...scope, ...change })).toThrow('ACCESS')
  }
  cluster.clock.advance(100)
  const b = cluster.recover(scope)
  expect(() => a.approve('tool-1', write)).toThrow('LEASE')
  expect(b.approve('tool-1', write).manifest.versions['skill.fix']).toBe('1')
  expect(b.hands.revision).toBe(1)
  const next = cluster.open(
    { ...scope, run: '2' },
    { model: scriptedModel([{ chunks: ['ok'] }]), grants: ['skill.fix'] },
  )
  expect(next.run('new').manifest.versions['skill.fix']).toBe('2')
})
test('a lost write receipt requires verification, replay does not dispatch', () => {
  const cluster = virtualCluster()
  const a = cluster.open(scope, {
    model: scriptedModel([{ tool: write }, { chunks: ['verified'] }]),
    grants: grant,
  })
  a.run('go')
  a.loseNextResult()
  expect(() => a.approve('tool-1', write)).toThrow('WORKER_LOST')
  cluster.clock.advance(101)
  const b = cluster.recover(scope)
  expect(b.drain().status).toBe('needs_reconciliation')
  expect(b.tick()).toBe(false)
  expect(() => b.reconcile('bad', 'verified')).toThrow('INVALID_STATE')
  expect(b.reconcile('tool-1', 'verified').output).toBe('verified')
  expect(b.hands.revision).toBe(1)
  expect(b.replay().history).toEqual([{ action: write, result: 'verified' }])
})
test('lost reads may be retried once', () => {
  const cluster = virtualCluster()
  const a = cluster.open(scope, {
    model: scriptedModel([
      { tool: { name: 'fs.read', args: { path: 'file' } } },
      { chunks: ['done'] },
    ]),
    grants: ['fs.read'],
  })
  a.loseNextResult()
  expect(() => a.run('go')).toThrow('WORKER_LOST')
  cluster.clock.advance(100)
  const b = cluster.recover(scope)
  expect(b.drain().output).toBe('done')
  expect(b.hands.calls).toHaveLength(2)
})
test('snapshot serialization preserves a queued effect and standalone event observation', () => {
  const c = virtualCluster()
  const a = c.open(scope, { model: scriptedModel([{ chunks: ['done'] }]) })
  const times: number[] = []
  a.subscribe((e) => times.push(e.time))
  a.start('hello')
  expect(times).toEqual([0])
  c.clock.advance(100)
  const b = c.recover(scope)
  expect(b.drain().output).toBe('done')
})
test('reject plugin drift on worker takeover', () => {
  const c = virtualCluster()
  const plugin = {
    name: 'p',
    version: '1',
    depends: [],
    setup: () => ({ tools: [], dispose() {} }),
  }
  const a = c.open(scope, { model: scriptedModel([{ chunks: ['one'] }]), plugins: [plugin] })
  a.start('go')
  plugin.version = '2'
  c.clock.advance(101)
  expect(() => c.recover(scope)).toThrow('PLUGIN_VERSION')
})
test('unchanged provider works on a replacement worker', () => {
  const c = virtualCluster()
  const a = c.open(scope, {
    model: scriptedModel([{ chunks: ['one'] }]),
    plugins: [{ name: 'p', version: '1', depends: [], setup: () => ({ tools: [], dispose() {} }) }],
  })
  a.start('go')
  c.clock.advance(101)
  expect(c.recover(scope).drain().output).toBe('one')
})
