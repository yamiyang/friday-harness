import { expect, test } from 'vitest'
import { compileContext, boot, parseSkill, type Plugin } from '@friday/harness'
import { initial } from '@friday/kernel'
import type { Tool } from '@friday/protocol'
const t: Tool = { name: 'read', fields: [], write: false, approval: false }
test('stable tools, history pairs, sources and pressure', () => {
  const s = initial()
  s.user = 'go'
  s.limits.context = 1000
  s.manifest.tools = [t, { ...t, name: 'alpha' }]
  s.history = [
    { action: { name: 'read', args: {} }, result: 'x'.repeat(4000) },
    { action: { name: 'read', args: {} }, result: 'ok' },
  ]
  const c = compileContext(s, ['skill text'])
  expect(c.tools).toEqual(['alpha', 'read'])
  expect(c.history).toEqual(s.history.slice(1))
  expect(c.prompt).toContain('skill text')
  expect(c.trimmed).toBe(1)
  expect(c.tokens).toBeGreaterThan(0)
  expect(
    compileContext({ ...s, manifest: { ...s.manifest, tools: s.manifest.tools.reverse() } }, [
      'skill text',
    ]),
  ).toEqual(c)
  s.limits.context = 1
  expect(() => compileContext(s, [])).toThrow('CONTEXT_LIMIT')
})
test('parse the supported subset of SKILL.md', () => {
  expect(parseSkill('---\nname: review\ndescription: Find defects\n---\nReview it.')).toEqual({
    name: 'review',
    description: 'Find defects',
    body: 'Review it.',
  })
  expect(() => parseSkill('bad')).toThrow('INVALID_SKILL')
})
test('dependencies initialize in order, disposal is reversed and idempotent', () => {
  const calls: string[] = []
  const plugin = (name: string, depends: string[] = []): Plugin => ({
    name,
    version: '1',
    depends,
    setup: () => {
      calls.push(name)
      return {
        tools: [{ ...t, name }],
        dispose() {
          calls.push('-' + name)
        },
      }
    },
  })
  const p = boot([plugin('z', ['a']), plugin('a')])
  expect(p.tools.map((x) => x.name)).toEqual(['a', 'z'])
  p.dispose()
  p.dispose()
  expect(calls).toEqual(['a', 'z', '-z', '-a'])
  expect(() => boot([plugin('x', ['y'])])).toThrow('MISSING')
  expect(() => boot([plugin('x', ['x'])])).toThrow('CYCLE')
  expect(() => boot([plugin('x'), plugin('x')])).toThrow('DUPLICATE')
  expect(() => boot([plugin('')])).toThrow('INVALID_PLUGIN')
  expect(() => boot([{ ...plugin('a'), version: '' }])).toThrow('INVALID_PLUGIN')
  expect(() =>
    boot([
      plugin('a'),
      plugin('b', ['a']),
      {
        ...plugin('bad'),
        setup: () => {
          throw Error('BOOT')
        },
      },
    ]),
  ).toThrow('BOOT')
  expect(calls.slice(-2)).toEqual(['-b', '-a'])
})
test('recursive dependency lookup initializes a later entry only once', () => {
  const middle: Plugin = {
    name: 'first',
    version: '1',
    depends: ['last'],
    setup: () => ({ tools: [t], dispose() {} }),
  }
  expect(boot([middle, { ...middle, name: 'last', depends: [] }]).tools).toHaveLength(2)
})
