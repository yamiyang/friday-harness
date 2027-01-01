import { expect, test } from 'vitest'
import { Registry } from '@friday/memory'
import { skillResource, serverResource, compileContext } from '@friday/harness'
import { createTestFriday, scriptedModel } from '@friday/testkit'
const registry = new Registry()
registry.publish(
  {},
  skillResource('1', '---\nname: fix\ndescription: Fix bugs\n---\nActivate guide', {
    guide: 'example',
  }),
)
const mcpName = 'mcp.repo.search'
registry.publish(
  {},
  serverResource('repo', '1', [{ name: 'search', fields: ['q'], approval: false, write: false }]),
)
test('load skill, reference, mock MCP with a scoped tool list', () => {
  const model = scriptedModel([
    { tool: { name: 'skill.fix', args: {} } },
    { tool: { name: 'skill.fix.ref', args: { path: 'guide' } } },
    { tool: { name: mcpName, args: { q: 'test' } } },
    { chunks: ['OK'] },
  ])
  const app = createTestFriday({
    model,
    registry,
    grants: ['skill.fix', mcpName],
    mcp: { [mcpName]: 'found' },
  })
  expect(app.run('inspect').output).toBe('OK')
  expect(model.calls[0]!.prompt).not.toContain('Activate guide')
  expect(model.calls[1]!.prompt).toContain('Activate guide')
  expect(model.calls[2]!.prompt).toContain('example')
  expect(model.calls[3]!.prompt).toContain('found')
  expect(model.calls[0]!.tools).toEqual([mcpName, 'skill.fix', 'skill.fix.ref'])
})
test('context overflow fails before a model call', () => {
  const app = createTestFriday({ model: scriptedModel([]), limits: { context: 1 } })
  expect(app.run('hello').output).toBe('CONTEXT_LIMIT')
})
test('missing ref, missing mock MCP and revoked tool are explicit', () => {
  const model = scriptedModel([
    { tool: { name: 'skill.fix.ref', args: { path: 'not-found' } } },
    { tool: { name: mcpName, args: { q: 'test' } } },
    { chunks: ['ok'] },
  ])
  const app = createTestFriday({ model, registry, grants: ['skill.fix', mcpName] })
  expect(app.run('test').history.map((h) => h.result)).toEqual(['NOT_FOUND', 'MCP_UNAVAILABLE'])
  const blocked = createTestFriday({
    model: scriptedModel([{ tool: { name: mcpName, args: { q: 'test' } } }]),
    registry,
    grants: [mcpName],
  })
  blocked.start('go')
  blocked.tick()
  blocked.revoke(mcpName)
  expect(blocked.drain().output).toBe('revoked')
})
test('plugins can transform decisions and context without bypassing permissions', () => {
  const app = createTestFriday({
    limits: { steps: 1 },
    model: scriptedModel([{ chunks: ['propose write'] }]),
    plugins: [
      {
        name: 'custom',
        version: '1',
        depends: [],
        setup: () => ({
          tools: [],
          dispose() {},
          strategy: () => ({ kind: 'tool', action: { name: 'fs.write', args: {} } }),
          context: (s, skills) => compileContext(s, skills),
        }),
      },
    ],
  })
  const state = app.run('go')
  expect(state.output).toBe('step_limit_reached')
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  expect(app.body.calls).toHaveLength(0)
  app.dispose()
})
test('loading resources does not shadow a built-in tool', () => {
  const app = createTestFriday({
    model: scriptedModel([{ tool: { name: 'fs.read', args: { path: 'x' } } }, { chunks: ['ok'] }]),
    registry,
    grants: ['skill.fix', mcpName, 'fs.read'],
  })
  expect(app.run('read').output).toBe('ok')
})
