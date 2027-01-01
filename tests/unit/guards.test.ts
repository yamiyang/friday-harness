import { expect, test } from 'vitest'
import { createTestFriday, scriptedModel, virtualCluster } from '@friday/testkit'
import { decide, initial } from '@friday/kernel'
import type { Command } from '@friday/protocol'
const read = { name: 'fs.read', args: { path: 'x' } }
const write = { name: 'fs.write', args: { path: 'x', content: 'a' } }
test('stop after a listener cancels during claim', () => {
  const app = createTestFriday({ model: scriptedModel([]) })
  app.subscribe((e) => {
    if (e.fact.name === 'started') app.cancel()
  })
  expect(app.run('stop').status).toBe('cancelled')
  expect(app.model.calls).toHaveLength(0)
})
test('revocation on claim cannot race tool execution', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  app.run('patch')
  app.subscribe((e) => {
    if (e.fact.name === 'started') app.revoke('fs.write')
  })
  expect(app.approve('tool-1', write).output).toBe('revoked')
  expect(app.body.revision).toBe(0)
})
test('a revoked approval is not recorded as accepted', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  app.run('patch')
  app.revoke('fs.write')
  app.approve('tool-1', write)
  expect(app.events().map((e) => e.fact.name)).not.toContain('tool_requested')
})
test('invalid tools count usage and scripts must not have leftovers', () => {
  const app = createTestFriday({
    model: scriptedModel([{ tool: read, usage: 4 }, { chunks: ['ok'], usage: 0 }]),
  })
  const state = app.run('go')
  expect(state).toMatchObject({ status: 'completed', output: 'ok', used: 4, step: 2 })
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  expect(() =>
    createTestFriday({ model: scriptedModel([{ chunks: ['ok'] }, { chunks: ['extra'] }]) }).run(
      'hi',
    ),
  ).toThrow('UNUSED')
})
test('do not allow writes disguised as other tool arguments', () => {
  const app = createTestFriday({
    grants: ['test.run'],
    model: scriptedModel([
      { tool: { name: 'test.run', args: [] as unknown as Record<string, string> } },
      { chunks: ['ok'] },
    ]),
  })
  const state = app.run('go')
  expect(state.output).toBe('ok')
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('INVALID_ARGUMENTS')
  expect(app.body.calls).toHaveLength(0)
  expect(() => decide(initial(), { type: 'typo' } as unknown as Command)).toThrow('INVALID_COMMAND')
})
test('pinned manifest carries internal strategy, model and template versions', () => {
  const app = createTestFriday({ model: scriptedModel([{ chunks: ['ok'] }]) })
  expect(app.run('hi').manifest.versions).toMatchObject({
    model: 'scripted@1',
    strategy: 'default@1',
    template: 'context@1',
    agent: 'friday@1',
  })
})
test('stale worker cannot revoke access or use its previous handle to mutate shared files', () => {
  const c = virtualCluster()
  const s = { tenant: 't', workspace: 'x', principal: 'u', session: '1', run: 'a' }
  const a = c.open(s, {
    model: scriptedModel([{ tool: write }, { chunks: ['ok'] }]),
    grants: ['fs.write'],
  })
  a.run('write')
  c.clock.advance(101)
  const b = c.recover(s)
  expect(() => a.revoke('fs.write')).toThrow('LEASE')
  expect(b.body).not.toHaveProperty('execute')
  expect(b.approve('tool-1', write).output).toBe('ok')
})
test('cancellation during a claimed write prevents dispatch and remains cancelled after reconciliation', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  app.run('patch')
  app.subscribe((e) => {
    if (e.fact.name === 'started') app.cancel()
  })
  expect(app.approve('tool-1', write).status).toBe('needs_reconciliation')
  expect(app.body.revision).toBe(0)
  expect(app.reconcile('tool-1', 'verified absent').status).toBe('cancelled')
  expect(app.model.calls).toHaveLength(1)
})
test('reject invalid runtime replies and missing limits', () => {
  const app = createTestFriday({
    model: scriptedModel([{ chunks: ['hello'] }]),
    plugins: [
      {
        name: 'bad',
        version: '1',
        depends: [],
        setup: () => ({ tools: [], dispose() {}, strategy: () => ({ kind: 'garbage' }) as never }),
      },
    ],
  })
  expect(app.run('go').output).toBe('invalid_reply')
  expect(() =>
    decide(initial(), {
      type: 'start',
      limits: {} as never,
      manifest: initial().manifest,
      user: 'x',
    }),
  ).toThrow('INVALID_LIMIT')
})
test('stale worker cannot dispatch through previously exposed handles or read scoped traces', () => {
  const c = virtualCluster()
  const scope = { tenant: 'T', workspace: 'x', principal: 'dev', session: 's', run: '1' }
  const a = c.open(scope, { model: scriptedModel([{ chunks: ['ok'] }]) })
  a.run('go')
  c.clock.advance(101)
  c.recover(scope)
  expect(() => a.body).toThrow('LEASE')
  expect(() => a.subscribe(() => {})).toThrow('LEASE')
  expect(() => a.model).toThrow('LEASE')
})
test('same principal cannot open a second task with a reused model script on another tenant', () => {
  const c = virtualCluster()
  const scope = { tenant: 'T', workspace: 'x', principal: 'dev', session: 's', run: '2' }
  const model = scriptedModel([{ chunks: ['private'] }])
  c.open(scope, { model })
  expect(() => c.open({ ...scope, tenant: 'b' }, { model })).toThrow('BOUND_MODEL')
})
test('revoked tool data cannot leak from prior observations into later model inputs', () => {
  const app = createTestFriday({
    model: scriptedModel([{ tool: read }, { chunks: ['finished'] }]),
    grants: ['fs.read'],
    files: { x: 'sensitive' },
  })
  app.start('go')
  app.tick()
  app.tick()
  app.revoke('fs.read')
  expect(app.drain().output).toBe('finished')
  expect(app.model.calls[1]!.prompt).not.toContain('sensitive')
  expect(app.model.calls[1]!.tools).toEqual([])
})
test('authorization for a pending approval binds the arguments before grant lookup', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  app.run('go')
  expect(() => app.approve('tool-1', read)).toThrow('INVALID_STATE')
  expect(app.deny('tool-1', write).output).toBe('denied')
})
