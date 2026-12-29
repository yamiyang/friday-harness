import { expect, test } from 'vitest'
import { Registry } from '@friday/memory'
import { resolveManifest, skillResource, serverResource } from '@friday/harness'
import type { Scope } from '@friday/protocol'
const a: Scope = { tenant: 'acme', workspace: 'p', principal: 'u', session: 's', run: 'x' }
const md = '---\nname: fix\ndescription: Fix bugs\n---\nUse the guide.'
const skill = (v: string) => skillResource(v, md, { guide: 'tips' })
const tool = { name: 'test', fields: [], write: false, approval: false }
test('pin canonical versions and enforce tenant/workspace overrides', () => {
  const db = new Registry()
  db.publish({}, skill('1'))
  db.publish({ tenant: 'acme' }, skill('2'))
  db.publish({ tenant: 'acme', workspace: 'p' }, skill('3'))
  expect(db.list(a)[0]?.version).toBe('3')
  expect(db.list({ ...a, workspace: 'q' })[0]?.version).toBe('2')
  expect(db.list({ ...a, tenant: 'b' })[0]?.version).toBe('1')
  const m = resolveManifest(db.list(a), [], ['skill.fix'], {})
  expect(m.skills).toEqual([{ name: 'fix', description: 'Fix bugs' }])
  expect(JSON.stringify(m)).not.toContain('Use the guide.')
  expect(db.pin(a, m)[0]).toEqual(skill('3'))
  db.publish({ tenant: 'acme', workspace: 'p' }, skill('4'))
  expect(db.pin(a, m)[0]?.version).toBe('3')
  expect(() => db.pin({ ...a, tenant: 'b' }, m)).toThrow('RESOURCE')
  expect(() => db.publish({}, skill('1'))).toThrow('IMMUTABLE')
  expect(() => db.publish({}, skill(''))).toThrow('RESOURCE')
  const updated = resolveManifest(db.list(a), [], ['skill.fix'], {})
  expect(updated.digest).not.toBe(m.digest)
  expect(() => db.pin(a, { ...m, digest: 'bad' })).toThrow('DIGEST')
})
test('namespace MCP and reject duplicate or missing names', () => {
  const server = serverResource('repo', '1', [tool])
  const m = resolveManifest([server], [], ['mcp.repo.test'], {})
  expect(m.tools[0]?.name).toBe('mcp.repo.test')
  expect(m.versions['mcp.repo']).toBe('1')
  expect(resolveManifest([server, skill('1')], [], [], {}).tools).toEqual([])
  expect(() => resolveManifest([], [tool, tool], ['test'], {})).toThrow('DUPLICATE_TOOL')
  expect(() => serverResource('bad.name', '1', [])).toThrow('INVALID_SERVER')
})
