import { test, expect, afterEach } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { LocalBody, needsReview } from '@friday/body'
import {
  createBodyAuthority,
  createFriday,
  createFridaySession,
  type BodyCapability,
  type ModelEvent,
  type ModelProvider,
  type Reply,
} from '@friday/agent'
import { MockBody } from '@friday/testkit'
import { digest, type Action, type BodyRequest } from '@friday/protocol'

const done = (reply: Reply): ModelEvent => ({ type: 'completed', usage: 1, reply })

const scope = { tenant: 'local', principal: 'u', session: 's', workspace: 'project', run: 'r' }
const temp: string[] = []
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function workspace() {
  const dir = mkdtempSync('.tools-')
  temp.push(dir)
  const root = dir + '/repo'
  mkdirSync(root)
  return { root, dir }
}
const tools = [
  'fs.read',
  'fs.write',
  'fs.edit',
  'fs.apply_patch',
  'fs.grep',
  'fs.glob',
  'fs.list',
]
function setup(root: string, exec = false) {
  const body = new LocalBody({ scope, root, exec })
  let seq = 0
  function request(action: BodyRequest['action']): BodyRequest {
    const operationId = digest(++seq)
    return {
      version: 1,
      bodyId: body.id,
      scope,
      action,
      manifestDigest: digest('v'),
      attempt: 1,
      operationId,
      executionId: operationId + '/1',
    }
  }
  async function run(action: BodyRequest['action']) {
    const out = []
    for await (const e of body.execute(request(action), new AbortController().signal)) out.push(e)
    return out.at(-1)
  }
  async function result(action: BodyRequest['action']) {
    const event = await run(action)
    if (event?.type !== 'completed') throw Error('failed: ' + JSON.stringify(event))
    return event.result
  }
  return { body, run, result }
}

test('capabilities advertise file, edit, search and optional exec tools', async () => {
  const { root } = workspace()
  const plain = setup(root)
  expect(await plain.body.capabilities(scope)).toEqual(tools)
  const withExec = setup(root, true)
  expect(await withExec.body.capabilities(scope)).toEqual([...tools, 'sandbox.exec'])
  await plain.body.close()
  await withExec.body.close()
})

test('fs.read keeps old calls and adds line ranges and truncation hints', async () => {
  const { root } = workspace()
  const { body, result, run } = setup(root)
  writeFileSync(root + '/lines.txt', 'alpha\nbeta\ngamma\ndelta\n')
  writeFileSync(root + '/plain.txt', 'one\ntwo')
  writeFileSync(root + '/empty.txt', '')
  writeFileSync(root + '/large.txt', 'line\n'.repeat(6000))
  expect(await result({ name: 'fs.read', args: { path: 'lines.txt' } })).toBe(
    'alpha\nbeta\ngamma\ndelta\n',
  )
  expect(await result({ name: 'fs.read', args: { path: 'plain.txt' } })).toBe('one\ntwo')
  expect(await result({ name: 'fs.read', args: { path: 'plain.txt', offset: '1' } })).toBe(
    '1| one\n2| two',
  )
  expect(await result({ name: 'fs.read', args: { path: 'lines.txt', offset: '2' } })).toBe(
    '2| beta\n3| gamma\n4| delta',
  )
  expect(
    await result({ name: 'fs.read', args: { path: 'lines.txt', offset: '2', limit: '2' } }),
  ).toBe('2| beta\n3| gamma\n[lines 2-3 of 4; use offset=4 to continue]')
  expect(
    await result({ name: 'fs.read', args: { path: 'lines.txt', offset: '3', limit: '5' } }),
  ).toBe('3| gamma\n4| delta')
  expect(await result({ name: 'fs.read', args: { path: 'lines.txt', offset: '9' } })).toBe(
    '[offset 9 is beyond end of file (4 lines)]',
  )
  expect(await result({ name: 'fs.read', args: { path: 'lines.txt', limit: '1' } })).toBe(
    '1| alpha\n[lines 1-1 of 4; use offset=2 to continue]',
  )
  expect(await result({ name: 'fs.read', args: { path: 'empty.txt', offset: '1' } })).toBe(
    '[no lines]',
  )
  const large = await result({ name: 'fs.read', args: { path: 'large.txt' } })
  expect(large.length).toBeLessThan(25000)
  expect(large).toContain('[truncated; use offset and limit to read more]')
  const range = await result({ name: 'fs.read', args: { path: 'large.txt', offset: '1', limit: '1' } })
  expect(range).toBe('1| line\n[lines 1-1 of 6000; use offset=2 to continue]')
  writeFileSync(root + '/emoji.txt', 'a'.repeat(24575) + '😀')
  const emoji = await result({ name: 'fs.read', args: { path: 'emoji.txt' } })
  expect(emoji).toBe('a'.repeat(24575) + '\n[truncated; use offset and limit to read more]')
  writeFileSync(root + '/huge.txt', 'z\n'.repeat(524289))
  const huge = await result({ name: 'fs.read', args: { path: 'huge.txt', offset: '1', limit: '1' } })
  expect(huge).toContain('1| z')
  expect(huge).toContain('[file truncated; use a smaller range]')
  for (const args of [
    { path: 'lines.txt', offset: '0' },
    { path: 'lines.txt', limit: '-1' },
    { path: 'lines.txt', offset: 'abc' },
    { path: 'lines.txt', limit: '1.5' },
    { path: 'lines.txt', extra: 'x' },
  ] as Record<string, string>[])
    expect(await run({ name: 'fs.read', args })).toMatchObject({
      type: 'failed',
      outcome: 'not_applied',
      code: 'INVALID_ARGUMENTS',
    })
  await body.close()
})

test('fs.edit replaces exact text, supports replace_all, and never writes on failure', async () => {
  const { root } = workspace()
  const { body, result, run } = setup(root)
  writeFileSync(root + '/note.txt', 'one two one\n', { mode: 0o640 })
  chmodSync(root + '/note.txt', 0o640)
  expect(
    await result({ name: 'fs.edit', args: { path: 'note.txt', old: 'one', new: '1' } }),
  ).toBe('AMBIGUOUS_MATCH')
  expect(readFileSync(root + '/note.txt', 'utf8')).toBe('one two one\n')
  expect(
    await result({
      name: 'fs.edit',
      args: { path: 'note.txt', old: 'one', new: '1', replace_all: 'true' },
    }),
  ).toBe('edited')
  expect(readFileSync(root + '/note.txt', 'utf8')).toBe('1 two 1\n')
  expect(statSync(root + '/note.txt').mode & 0o777).toBe(0o640)
  expect(
    await result({ name: 'fs.edit', args: { path: 'note.txt', old: 'missing', new: 'x' } }),
  ).toBe('NO_MATCH')
  expect(
    await result({ name: 'fs.edit', args: { path: 'missing.txt', old: 'a', new: 'b' } }),
  ).toBe('NOT_FOUND')
  expect(
    await result({ name: 'fs.edit', args: { path: 'note.txt', old: 'two', new: '2', replace_all: 'false' } }),
  ).toBe('edited')
  expect(readFileSync(root + '/note.txt', 'utf8')).toBe('1 2 1\n')
  expect(
    await run({ name: 'fs.edit', args: { path: 'note.txt', old: '', new: 'x' } }),
  ).toMatchObject({ type: 'failed', outcome: 'not_applied', code: 'INVALID_ARGUMENTS' })
  expect(
    await run({ name: 'fs.edit', args: { path: 'note.txt', old: 'a', new: 'b', replace_all: 'yes' } }),
  ).toMatchObject({ type: 'failed', outcome: 'not_applied', code: 'INVALID_ARGUMENTS' })
  writeFileSync(root + '/huge.txt', 'x'.repeat(24577))
  expect(
    await result({ name: 'fs.edit', args: { path: 'huge.txt', old: 'x', new: 'y' } }),
  ).toBe('ACCESS_DENIED')
  writeFileSync(root + '/binary.txt', 'a\0b')
  expect(
    await result({ name: 'fs.edit', args: { path: 'binary.txt', old: 'a', new: 'z' } }),
  ).toBe('ACCESS_DENIED')
  writeFileSync(root + '/grow.txt', 'x' + 'a'.repeat(24575))
  expect(
    await result({ name: 'fs.edit', args: { path: 'grow.txt', old: 'x', new: 'yy' } }),
  ).toBe('WRITE_FAILED')
  expect(readFileSync(root + '/grow.txt', 'utf8')).toBe('x' + 'a'.repeat(24575))
  expect(await result({ name: 'fs.edit', args: { path: '.env', old: 'a', new: 'b' } })).toBe(
    'ACCESS_DENIED',
  )
  await body.close()
})

test('fs.apply_patch applies multiple unified hunks atomically and rejects bad patches', async () => {
  const { root } = workspace()
  const { body, result, run } = setup(root)
  const original = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', ''].join('\n')
  writeFileSync(root + '/app.txt', original)
  const patch = [
    '--- a/app.txt',
    '+++ b/app.txt',
    '@@ -1,3 +1,3 @@',
    ' one',
    '-two',
    '+TWO',
    ' three',
    '@@ -5,3 +5,4 @@',
    ' five',
    '-six',
    '+SIX',
    '+added',
    ' seven',
    '',
  ].join('\n')
  expect(await result({ name: 'fs.apply_patch', args: { patch } })).toBe('patched')
  expect(readFileSync(root + '/app.txt', 'utf8')).toBe(
    ['one', 'TWO', 'three', 'four', 'five', 'SIX', 'added', 'seven', ''].join('\n'),
  )
  const before = readFileSync(root + '/app.txt', 'utf8')
  const mismatch = patch.replace(' five', ' nope')
  expect(await result({ name: 'fs.apply_patch', args: { patch: mismatch } })).toBe('PATCH_FAILED')
  expect(readFileSync(root + '/app.txt', 'utf8')).toBe(before)
  for (const bad of [
    'not a patch',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1,1 +1,1 @@\n-x\n+y\n--- a/other\n+++ b/other\n@@ -1 +1 @@\n-a\n+b\n',
    '--- a/app.txt\n+++ b/other.txt\n@@ -1 +1 @@\n-one\n+ONE\n',
    '--- /dev/null\n+++ b/app.txt\n@@ -1 +1 @@\n-one\n+ONE\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1,2 +1,1 @@\n one\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n+one\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ nope @@\n one\n',
    '--- a/app.txt\n--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n-one\n+ONE\n',
    '--- a/app.txt\n+++ b/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n-one\n+ONE\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n\\ No newline at end of file\n-one\n+ONE\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n\n-one\n+ONE\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n?bad\n-one\n+ONE\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -0,0 +1 @@\n+new\n',
    '--- a/app.txt\n+++ b/app.txt\n@@ -1 +0,0 @@\n-one\n',
    '--- a/../x\n+++ b/../x\n@@ -1 +1 @@\n-one\n+ONE\n',
  ])
    expect(await result({ name: 'fs.apply_patch', args: { patch: bad } })).toBe('INVALID_PATCH')
  writeFileSync(root + '/noprefix.txt', 'one\n')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch: '--- noprefix.txt\n+++ noprefix.txt\n@@ -1 +1 @@\n-one\n+ONE',
      },
    }),
  ).toBe('patched')
  expect(readFileSync(root + '/noprefix.txt', 'utf8')).toBe('ONE\n')
  writeFileSync(root + '/noeol.txt', 'one\ntwo')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch:
          '--- a/noeol.txt\n+++ b/noeol.txt\n@@ -1,2 +1,3 @@\n one\n two\n+three\n\\ No newline at end of file\n',
      },
    }),
  ).toBe('patched')
  expect(readFileSync(root + '/noeol.txt', 'utf8')).toBe('one\ntwo\nthree')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch:
          '--- a/noeol.txt\n+++ b/noeol.txt\n@@ -1,3 +1,2 @@\n one\n two\n-three\n\\ No newline at end of file\n',
      },
    }),
  ).toBe('patched')
  expect(readFileSync(root + '/noeol.txt', 'utf8')).toBe('one\ntwo')
  writeFileSync(root + '/only.txt', 'only\n')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch: '--- a/only.txt\n+++ b/only.txt\n@@ -1 +1,0 @@\n-only\n',
      },
    }),
  ).toBe('patched')
  expect(readFileSync(root + '/only.txt', 'utf8')).toBe('')
  writeFileSync(root + '/empty.txt', '')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch: '--- a/empty.txt\n+++ b/empty.txt\n@@ -1,0 +1,1 @@\n+new\n',
      },
    }),
  ).toBe('PATCH_FAILED')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch:
          '--- a/app.txt\n+++ b/app.txt\n@@ -1,1 +1,1 @@\n-one\n+ONE\n@@ -1,1 +1,1 @@\n-one\n+ONE\n',
      },
    }),
  ).toBe('PATCH_FAILED')
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch: '--- a/app.txt\n+++ b/app.txt\n@@ -100,1 +100,1 @@\n-one\n+ONE\n',
      },
    }),
  ).toBe('PATCH_FAILED')
  writeFileSync(root + '/grow.txt', 'x\n'.repeat(12288))
  expect(
    await result({
      name: 'fs.apply_patch',
      args: {
        patch: '--- a/grow.txt\n+++ b/grow.txt\n@@ -12288,1 +12288,2 @@\n x\n+y\n',
      },
    }),
  ).toBe('WRITE_FAILED')
  expect(
    await result({ name: 'fs.apply_patch', args: { patch: '--- a/missing\n+++ b/missing\n@@ -1 +1 @@\n-a\n+b\n' } }),
  ).toBe('NOT_FOUND')
  expect(await run({ name: 'fs.apply_patch', args: { patch: '' } })).toMatchObject({
    type: 'failed',
    outcome: 'not_applied',
    code: 'INVALID_ARGUMENTS',
  })
  await body.close()
})

test('fs.grep searches literally or by regex with context, glob and result limits', async () => {
  const { root } = workspace()
  const { body, result, run } = setup(root)
  mkdirSync(root + '/src/deep', { recursive: true })
  mkdirSync(root + '/node_modules/pkg', { recursive: true })
  mkdirSync(root + '/.git', { recursive: true })
  writeFileSync(root + '/src/app.ts', 'const total = 1\nfunction calculateTotal() {\n  return total\n}\n')
  writeFileSync(root + '/src/deep/util.ts', 'export const total = 2\n// calculateTotal reference\n')
  writeFileSync(root + '/src/readme.md', 'total in docs\n')
  writeFileSync(root + '/node_modules/pkg/index.ts', 'total ignored\n')
  writeFileSync(root + '/.git/config', 'total ignored\n')
  writeFileSync(root + '/.env', 'total secret\n')
  writeFileSync(root + '/binary.ts', 'total\0binary')
  writeFileSync(root + '/src/noeol.ts', 'total')
  const literal = await result({
    name: 'fs.grep',
    args: { pattern: 'total', path: 'src', context: '1', maxResults: '20' },
  })
  expect(literal).toContain('src/app.ts:1: const total = 1')
  expect(literal).toContain('src/app.ts-2- function calculateTotal() {')
  expect(literal).toContain('src/deep/util.ts:1: export const total = 2')
  expect(literal).toContain('src/readme.md:1: total in docs')
  expect(literal).toContain('src/noeol.ts:1: total')
  expect(literal).not.toContain('node_modules')
  expect(literal).not.toContain('.git')
  expect(literal).not.toContain('.env')
  expect(literal).not.toContain('binary.ts')
  const regex = await result({
    name: 'fs.grep',
    args: { pattern: 'calculate[A-Z]\\w+', path: 'src', regex: 'true', glob: '*.ts' },
  })
  expect(regex).toContain('src/app.ts:2: function calculateTotal() {')
  expect(regex).toContain('src/deep/util.ts:2: // calculateTotal reference')
  expect(regex).not.toContain('readme.md')
  expect(await result({ name: 'fs.grep', args: { pattern: 'missing' } })).toBe('NO_MATCH')
  const capped = await result({
    name: 'fs.grep',
    args: { pattern: 'total', path: 'src', maxResults: '1' },
  })
  expect(capped).toContain('[results truncated at 1; refine the search]')
  expect(await result({ name: 'fs.grep', args: { pattern: 'total', path: 'missing' } })).toBe(
    'NOT_FOUND',
  )
  expect(await result({ name: 'fs.grep', args: { pattern: 'total', path: '.env' } })).toBe(
    'ACCESS_DENIED',
  )
  expect(await result({ name: 'fs.grep', args: { pattern: 'total', path: 'src/app.ts' } })).toContain(
    'src/app.ts:1: const total = 1',
  )
  expect(
    await result({
      name: 'fs.grep',
      args: { pattern: 'total', path: 'src', glob: 'deep/*.ts' },
    }),
  ).toBe('src/deep/util.ts:1: export const total = 2')
  expect(await result({ name: 'fs.grep', args: { pattern: 'total', path: '.' } })).toContain(
    'src/app.ts:1: const total = 1',
  )
  symlinkSync('app.ts', root + '/src/link.ts')
  expect(await result({ name: 'fs.grep', args: { pattern: 'total', path: 'src/link.ts' } })).toBe(
    'ACCESS_DENIED',
  )
  expect(
    await run({ name: 'fs.grep', args: { pattern: '[', regex: 'true' } }),
  ).toMatchObject({ type: 'failed', outcome: 'not_applied', code: 'INVALID_ARGUMENTS' })
  expect(
    await run({ name: 'fs.grep', args: { pattern: 'x', context: '-1' } }),
  ).toMatchObject({ type: 'failed', outcome: 'not_applied', code: 'INVALID_ARGUMENTS' })
  expect(
    await run({ name: 'fs.grep', args: { pattern: 'x', maxResults: '0' } }),
  ).toMatchObject({ type: 'failed', outcome: 'not_applied', code: 'INVALID_ARGUMENTS' })
  await body.close()
})

test('fs.glob and fs.list find files while ignoring dependencies and secrets', async () => {
  const { root } = workspace()
  const { body, result, run } = setup(root)
  mkdirSync(root + '/src/sub', { recursive: true })
  mkdirSync(root + '/node_modules/pkg', { recursive: true })
  mkdirSync(root + '/.git', { recursive: true })
  writeFileSync(root + '/src/a.ts', 'a')
  writeFileSync(root + '/src/sub/b.ts', 'b')
  writeFileSync(root + '/src/readme.md', 'c')
  writeFileSync(root + '/.env', 'secret')
  writeFileSync(root + '/node_modules/pkg/x.ts', 'ignored')
  writeFileSync(root + '/.git/config', 'ignored')
  symlinkSync('a.ts', root + '/src/link.ts')
  expect(await result({ name: 'fs.glob', args: { pattern: '**/*.ts', path: 'src' } })).toBe(
    'src/a.ts\nsrc/sub/b.ts',
  )
  expect(await result({ name: 'fs.glob', args: { pattern: 'src/*.ts' } })).toBe('src/a.ts')
  expect(await result({ name: 'fs.glob', args: { pattern: '*.md', path: 'src' } })).toBe(
    'src/readme.md',
  )
  expect(await result({ name: 'fs.glob', args: { pattern: '?.ts', path: 'src' } })).toBe(
    'src/a.ts',
  )
  expect(await result({ name: 'fs.glob', args: { pattern: 'src/**.ts' } })).toBe(
    'src/a.ts\nsrc/sub/b.ts',
  )
  expect(await result({ name: 'fs.glob', args: { pattern: '*.nope' } })).toBe('NO_MATCH')
  expect(
    await result({ name: 'fs.glob', args: { pattern: '**/*.ts', path: 'src', maxResults: '1' } }),
  ).toContain('[results truncated at 1; refine the pattern]')
  expect(await result({ name: 'fs.glob', args: { pattern: '*.ts', path: 'missing' } })).toBe(
    'NOT_FOUND',
  )
  expect(await result({ name: 'fs.glob', args: { pattern: '*.ts', path: 'src/a.ts' } })).toBe(
    'NOT_A_DIRECTORY',
  )
  for (const pattern of ['', '../*.ts', '/abs/*.ts', 'a\\b', 'a/../b'])
    expect(await run({ name: 'fs.glob', args: { pattern } })).toMatchObject({
      type: 'failed',
      outcome: 'not_applied',
      code: 'INVALID_ARGUMENTS',
    })
  expect(await result({ name: 'fs.list', args: {} })).toBe('src/')
  expect(await result({ name: 'fs.list', args: { path: '.' } })).toBe('src/')
  expect(await result({ name: 'fs.list', args: { path: 'src' } })).toBe(
    'src/a.ts\nsrc/readme.md\nsrc/sub/',
  )
  expect(await result({ name: 'fs.list', args: { path: 'src/sub' } })).toBe('src/sub/b.ts')
  expect(await result({ name: 'fs.list', args: { path: 'src/a.ts' } })).toBe('NOT_A_DIRECTORY')
  expect(await result({ name: 'fs.list', args: { path: 'missing' } })).toBe('NOT_FOUND')
  expect(await result({ name: 'fs.list', args: { path: '.env' } })).toBe('ACCESS_DENIED')
  mkdirSync(root + '/empty')
  expect(await result({ name: 'fs.list', args: { path: 'empty' } })).toBe('NO_ENTRIES')
  await body.close()
})

test('sandbox.exec accepts a relative cwd and rejects unsafe directories', async () => {
  const { root } = workspace()
  const { body, result } = setup(root, true)
  mkdirSync(root + '/src/sub', { recursive: true })
  writeFileSync(root + '/src/sub/file.txt', 'ok')
  expect(await result({ name: 'sandbox.exec', args: { command: 'cat file.txt', cwd: 'src/sub' } })).toBe(
    'ok\nexit=0',
  )
  expect(await result({ name: 'sandbox.exec', args: { command: 'pwd', cwd: '.' } })).toContain(
    root + '\n\nexit=0',
  )
  symlinkSync('..', root + '/src/link')
  expect(await result({ name: 'sandbox.exec', args: { command: 'pwd', cwd: 'missing' } })).toBe(
    'ACCESS_DENIED',
  )
  expect(await result({ name: 'sandbox.exec', args: { command: 'pwd', cwd: 'src/link' } })).toBe(
    'ACCESS_DENIED',
  )
  expect(await result({ name: 'sandbox.exec', args: { command: 'pwd', cwd: 'src/sub/file.txt' } })).toBe(
    'ACCESS_DENIED',
  )
  await body.close()
})

test('permissions auto-approve searches and keep writes and sensitive paths reviewed', () => {
  for (const name of ['fs.grep', 'fs.glob', 'fs.list'])
    expect(needsReview({ name, args: { pattern: 'x', path: 'src' } })).toBe(false)
  expect(needsReview({ name: 'fs.grep', args: { pattern: 'x' } })).toBe(false)
  expect(needsReview({ name: 'fs.list', args: {} })).toBe(false)
  expect(needsReview({ name: 'fs.read', args: { path: 'src/a.ts' } })).toBe(false)
  expect(needsReview({ name: 'fs.grep', args: { pattern: 'x', path: '.env' } })).toBe(true)
  expect(needsReview({ name: 'fs.edit', args: { path: 'note.txt', old: 'a', new: 'b' } })).toBe(false)
  expect(needsReview({ name: 'fs.edit', args: { path: 'package.json', old: 'a', new: 'b' } })).toBe(
    true,
  )
  expect(
    needsReview({ name: 'fs.edit', args: { path: 'note.txt', old: 'a', new: '#!/bin/sh' } }),
  ).toBe(true)
  expect(
    needsReview({ name: 'fs.apply_patch', args: { patch: '--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-a\n+b\n' } }),
  ).toBe(false)
  expect(
    needsReview({ name: 'fs.apply_patch', args: { patch: '--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-a\n+b\n' } }),
  ).toBe(true)
})

test('the agent loop uses grep, ranged read and apply_patch to make a multi-hunk edit', async () => {
  const { root } = workspace()
  const original = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
  writeFileSync(root + '/app.ts', original.replace('line 5', 'target()') + '')
  const inputs: unknown[] = []
  let calls = 0
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      calls++
      if (calls === 1)
        yield done({
          kind: 'tool',
          action: { name: 'fs.grep', args: { pattern: 'target', path: '.' } },
        })
      else if (calls === 2)
        yield done({
          kind: 'tool',
          action: { name: 'fs.read', args: { path: 'app.ts', offset: '3', limit: '5' } },
        })
      else if (calls === 3) {
        const patch = [
          '--- a/app.ts',
          '+++ b/app.ts',
          '@@ -5,1 +5,1 @@',
          '-target()',
          '+changed()',
          '@@ -28,1 +28,1 @@',
          '-line 28',
          '+LINE28',
          '',
        ].join('\n')
        yield done({ kind: 'tool', action: { name: 'fs.apply_patch', args: { patch } } })
      } else yield done({ kind: 'text', text: 'done' })
    },
  }
  const session = createFridaySession({
    provider,
    providerId: 'test@1',
    scope,
    body: new LocalBody({ scope, root }),
    grants: tools,
  })
  const state = await session.send('edit app', async () => true)
  expect(state.status).toBe('completed')
  expect(state.step).toBe(4)
  expect(state.history.map((h) => h.action.name)).toEqual(['fs.grep', 'fs.read', 'fs.apply_patch'])
  expect(state.history[0]!.result).toContain('app.ts:5: target()')
  expect(state.history[1]!.result).toContain('5| target()')
  const updated = readFileSync(root + '/app.ts', 'utf8').split('\n')
  expect(updated[4]).toBe('changed()')
  expect(updated[27]).toBe('LINE28')
  expect(inputs).toHaveLength(4)
})

test('a body grant with the new capabilities can read, search and edit', async () => {
  const { root } = workspace()
  writeFileSync(root + '/a.txt', 'hello\n')
  let calls = 0
  const provider: ModelProvider = {
    async *generate() {
      calls++
      yield {
        type: 'completed',
        usage: 1,
        reply:
          calls === 1
            ? { kind: 'tool', action: { name: 'fs.grep', args: { pattern: 'hello' } } }
            : { kind: 'text', text: 'found' },
      }
    },
  }
  const session = createFridaySession({
    provider,
    providerId: 'test@1',
    scope,
    body: new LocalBody({ scope, root }),
    grants: ['fs.grep'],
  })
  const state = await session.send('find hello')
  expect(state.status).toBe('completed')
  expect(state.history[0]!.result).toContain('a.txt:1: hello')
})

test('optional fields reach the provider schema as optional properties', async () => {
  const { root } = workspace()
  const bodies: string[] = []
  const transport = async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(String(init?.body))
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    })
  }
  const app = createFriday({
    baseURL: 'https://example.test/v1',
    apiKey: 'test-key',
    model: 'test-model',
    transport,
    root,
    grants: tools,
  })
  await app.run('hi')
  const schema = JSON.parse(bodies[0]!).tools as {
    function: { name: string; parameters: { required: string[]; properties: Record<string, unknown> } }
  }[]
  const read = schema.find((t) => t.function.name === 'fs_read')!
  expect(read.function.parameters.properties).toMatchObject({
    path: { type: 'string' },
    offset: { type: 'string' },
    limit: { type: 'string' },
  })
  expect(read.function.parameters.required).toEqual(['path'])
  const edit = schema.find((t) => t.function.name === 'fs_edit')!
  expect(edit.function.parameters.required).toEqual(['path', 'old', 'new'])
  const grep = schema.find((t) => t.function.name === 'fs_grep')!
  expect(grep.function.parameters.required).toEqual(['pattern'])
  expect(grep.function.parameters.properties).toHaveProperty('maxResults')
  const patch = schema.find((t) => t.function.name === 'fs_apply_patch')!
  expect(patch.function.parameters.required).toEqual(['patch'])
})

test('body grants validate search, patch and exec paths before dispatch', async () => {
  const body = new MockBody()
  body.capabilities = async () => [...tools, 'sandbox.exec']
  const authority = createBodyAuthority(body, {
    tenant: 'local',
    workspace: 'w',
    principal: 'p',
    session: 'worker',
  })
  const sessionScope = { tenant: 'local', workspace: 'w', principal: 'p', session: 's', run: 'r' }
  const grant = authority.issue({
    principal: 'p',
    session: 's',
    relationship: 'private',
    capabilities: [...tools, 'sandbox.exec'] as BodyCapability[],
    approval: 'automatic',
  })
  const actions: Action[] = [
    { name: 'fs.grep', args: { pattern: 'x' } },
    { name: 'fs.grep', args: { pattern: 'x', path: '.' } },
    { name: 'fs.grep', args: { pattern: 'x', path: 'src/a' } },
    { name: 'fs.glob', args: { pattern: '*' } },
    { name: 'fs.list', args: {} },
    { name: 'fs.apply_patch', args: { patch: '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n' } },
    { name: 'sandbox.exec', args: { command: 'pwd' } },
    { name: 'sandbox.exec', args: { command: 'pwd', cwd: '.' } },
    { name: 'sandbox.exec', args: { command: 'pwd', cwd: 'src' } },
    { name: 'sandbox.exec', args: { command: 'pwd', cwd: '../x' } },
  ]
  let index = 0
  const provider: ModelProvider = {
    async *generate() {
      const action = actions[index++]
      yield done(action ? { kind: 'tool', action } : { kind: 'text', text: 'done' })
    },
  }
  const state = await createFridaySession({
    provider,
    providerId: 'test@1',
    scope: sessionScope,
    bodyAccess: grant,
  }).send('check paths')
  expect(state.history).toHaveLength(actions.length)
  expect(state.history.at(-1)!.result).toContain('INVALID_PATH')
  const directoryGrant = authority.issue({
    principal: 'p',
    session: 's',
    relationship: 'private',
    capabilities: ['fs.grep', 'fs.apply_patch'],
    directory: 'src',
    approval: 'automatic',
  })
  const scoped: Action[] = [
    { name: 'fs.grep', args: { pattern: 'x' } },
    { name: 'fs.grep', args: { pattern: 'x', path: 'src/a' } },
    { name: 'fs.grep', args: { pattern: 'x', path: 'other/a' } },
    { name: 'fs.apply_patch', args: { patch: '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n' } },
  ]
  index = 0
  const scopedProvider: ModelProvider = {
    async *generate() {
      const action = scoped[index++]
      yield done(action ? { kind: 'tool', action } : { kind: 'text', text: 'done' })
    },
  }
  const scopedState = await createFridaySession({
    provider: scopedProvider,
    providerId: 'test@1',
    scope: sessionScope,
    bodyAccess: directoryGrant,
  }).send('check scoped paths')
  expect(scopedState.history[0]!.result).toContain('INVALID_PATH')
  expect(scopedState.history[1]!.result).not.toContain('INVALID_PATH')
  expect(scopedState.history[2]!.result).toContain('INVALID_PATH')
  expect(scopedState.history[3]!.result).toContain('INVALID_PATH')
})

test('benchmark: searching and patching beats reading every file and rewriting it', async () => {
  const files = Array.from({ length: 10 }, (_, i) => `src/file${i + 1}.ts`)
  const makeWorkspace = () => {
    const { root } = workspace()
    mkdirSync(root + '/src')
    for (const [i, file] of files.entries()) {
      const body =
        i === files.length - 1
          ? Array.from({ length: 20 }, (_, n) =>
              n === 4 ? 'export function calculateTotal() {' : `const v${n} = ${n}`,
            ).join('\n') + '\n'
          : `export const file${i + 1} = ${i + 1}\n`
      writeFileSync(root + '/' + file, body)
    }
    return root
  }
  function runLegacy(root: string) {
    let calls = 0
    const provider: ModelProvider = {
      async *generate() {
        calls++
        if (calls <= files.length) {
          yield done({
            kind: 'tool',
            action: { name: 'fs.read', args: { path: files[calls - 1]! } },
          })
          return
        }
        if (calls === files.length + 1) {
          const target = files.at(-1)!
          const content = readFileSync(root + '/' + target, 'utf8').replace(
            'export function calculateTotal() {',
            'export function calculateTotal() { // updated',
          )
          yield done({
            kind: 'tool',
            action: { name: 'fs.write', args: { path: target, content } },
          })
          return
        }
        yield done({ kind: 'text', text: 'done' })
      },
    }
    return createFridaySession({
      provider,
      providerId: 'test@1',
      scope,
      body: new LocalBody({ scope, root }),
      grants: ['fs.read', 'fs.write'],
    }).send('find and update calculateTotal', async () => true)
  }
  function runEfficient(root: string) {
    let calls = 0
    let target = ''
    let line = 0
    const provider: ModelProvider = {
      async *generate(input) {
        calls++
        if (calls === 1) {
          yield done({
            kind: 'tool',
            action: { name: 'fs.grep', args: { pattern: 'calculateTotal', path: 'src' } },
          })
          return
        }
        if (calls === 2) {
          const result = input.history.at(-1)!.result
          const match = /^([^:]+):(\d+):/.exec(result)!
          target = match[1]!
          line = Number(match[2])
          yield done({
            kind: 'tool',
            action: { name: 'fs.read', args: { path: target, offset: String(line), limit: '3' } },
          })
          return
        }
        if (calls === 3) {
          const patch = [
            '--- a/' + target,
            '+++ b/' + target,
            `@@ -${line},1 +${line},1 @@`,
            '-export function calculateTotal() {',
            '+export function calculateTotal() { // updated',
            '',
          ].join('\n')
          yield done({ kind: 'tool', action: { name: 'fs.apply_patch', args: { patch } } })
          return
        }
        yield done({ kind: 'text', text: 'done' })
      },
    }
    return createFridaySession({
      provider,
      providerId: 'test@1',
      scope,
      body: new LocalBody({ scope, root }),
      grants: ['fs.grep', 'fs.read', 'fs.apply_patch'],
    }).send('find and update calculateTotal', async () => true)
  }
  const legacy = await runLegacy(makeWorkspace())
  const efficient = await runEfficient(makeWorkspace())
  expect(legacy.status).toBe('completed')
  expect(efficient.status).toBe('completed')
  expect(legacy.step).toBe(files.length + 2)
  expect(efficient.step).toBe(4)
  expect(efficient.history.length).toBeLessThanOrEqual(legacy.history.length / 3)
  console.log(
    `tool benchmark legacy steps=${legacy.step} calls=${legacy.history.length}; efficient steps=${efficient.step} calls=${efficient.history.length}`,
  )
})
