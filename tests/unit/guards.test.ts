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
  expect(app.hands.revision).toBe(0)
})
test('a revoked approval is not recorded as accepted', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: write }]), grants: ['fs.write'] })
  app.run('patch')
  app.revoke('fs.write')
  app.approve('tool-1', write)
  expect(app.events().map((e) => e.fact.name)).not.toContain('tool_requested')
})
test('invalid tools count usage and scripts must not have leftovers', () => {
  const app = createTestFriday({ model: scriptedModel([{ tool: read, usage: 4 }]) })
  expect(app.run('go').used).toBe(4)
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
    ]),
  })
  expect(app.run('go').output).toBe('invalid_tool')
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
  expect(a.hands).not.toHaveProperty('execute')
  expect(b.approve('tool-1', write).output).toBe('ok')
})
