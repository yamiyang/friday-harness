import { expect, test } from 'vitest'
import { scriptedModel, virtualCluster } from '@friday/testkit'
import { skillResource, serverResource } from '@friday/harness'
import { replay, checkpoint } from '@friday/runtime'

const scope = { tenant: 'team', workspace: 'code', principal: 'dev', session: 'thread', run: '1' }
const skill = (v: string) =>
  skillResource(v, '---\nname: fix\ndescription: fix code\n---\nGuide ' + v, {})
const grants = ['skill.fix', 'fs.read', 'fs.write', 'mcp.repo.test']
const patch = { name: 'fs.write', args: { path: 'index.ts', content: 'export const answer = 42' } }
test('F6: transfer an approval, preserve the old skill, execute once and replay without I/O', () => {
  const cluster = virtualCluster()
  cluster.registry.publish({}, skill('1'))
  cluster.registry.publish(
    {},
    serverResource('repo', '1', [{ name: 'test', fields: [], approval: false, write: false }]),
  )
  const model = scriptedModel([
    { tool: { name: 'fs.read', args: { path: 'index.ts' } } },
    { tool: patch },
    { tool: { name: 'skill.fix', args: {} } },
    { tool: { name: 'mcp.repo.test', args: {} } },
    { chunks: ['Tests ', 'passed'] },
  ])
  const first = cluster.open(scope, {
    model,
    files: { 'index.ts': 'export const answer = 41' },
    grants,
    mcp: { 'mcp.repo.test': '1 passed' },
  })
  const pending = first.run('Fix the answer')
  expect(pending.approval).toEqual(patch)
  expect(first.hands.revision).toBe(0)
  const snap = first.checkpoint()
  cluster.registry.publish({}, skill('2'))
  cluster.clock.advance(100)
  expect(() => cluster.recover({ ...scope, tenant: 'another' })).toThrow('ACCESS')
  const replacement = cluster.recover(scope)
  const final = replacement.approve('tool-2', patch)
  expect(final).toMatchObject({ output: 'Tests passed', used: 5, status: 'completed' })
  expect(final.history.map((h) => h.result)).toEqual([
    'export const answer = 41',
    'written:1',
    'Guide 1',
    '1 passed',
  ])
  expect(replacement.hands.revision).toBe(1)
  const second = cluster.open(
    { ...scope, run: 'new' },
    { model: scriptedModel([{ chunks: ['ok'] }]), grants },
  )
  expect(second.run('inspect').manifest.versions['skill.fix']).toBe('2')
  const events = replacement.events()
  expect(replay(scope, events, snap)).toEqual(final)
  expect(replay(scope, events)).toEqual(final)
  expect(replacement.events()).toEqual(events)
  expect(model.calls).toHaveLength(5)
  expect(replacement.hands.calls).toHaveLength(2)
  model.assertConsumed()
})

test('identical run IDs isolate files, MCP data, streams and credentials', () => {
  const cluster = virtualCluster()
  cluster.registry.publish(
    {},
    serverResource('repo', '1', [{ name: 'test', fields: [], write: false, approval: false }]),
  )
  for (const tenant of ['one', 'two']) {
    const agent = cluster.open(
      { ...scope, tenant },
      {
        env: { USER: tenant },
        files: { x: tenant },
        mcp: { 'mcp.repo.test': tenant },
        grants: [...grants, 'env.read'],
        model: scriptedModel([
          { tool: { name: 'env.read', args: { key: 'USER' } } },
          { tool: { name: 'fs.read', args: { path: 'x' } } },
          { tool: { name: 'mcp.repo.test', args: {} } },
          { chunks: ['ok'] },
        ]),
      },
    )
    const observed = new Set<string>()
    agent.subscribe((e) => observed.add(e.scope.tenant))
    expect(agent.run('inspect').history.map((h) => h.result)).toEqual([tenant, tenant, tenant])
    expect([...observed]).toEqual([tenant])
  }
})
test('replay after any prefix agrees with the online state', () => {
  const c = virtualCluster()
  const worker = c.open(scope, {
    model: scriptedModel([{ error: 'timeout' }, { chunks: ['retry ok'] }]),
  })
  const done = worker.run('go')
  const all = worker.events()
  for (let n = 1; n <= all.length; n++)
    expect(replay(scope, all, checkpoint(scope, all.slice(0, n)))).toEqual(done)
})
