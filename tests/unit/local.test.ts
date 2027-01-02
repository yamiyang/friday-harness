import { test, expect, vi, afterEach } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  rmSync,
  readFileSync,
  writeFileSync,
  linkSync,
  readdirSync,
  statSync,
  renameSync,
  chmodSync,
} from 'node:fs'
import { createFriday } from '@friday/agent'
import { digest, type BodyRequest } from '@friday/protocol'
import * as adapters from '@friday/body'
const scope = { tenant: 'local', principal: 'u', session: 's', workspace: 'project', run: 'r' }
const temp: string[] = []
function workspace() {
  const dir = mkdtempSync('.local-')
  temp.push(dir)
  const root = dir + '/repo'
  mkdirSync(root)
  writeFileSync(dir + '/outside', 'private')
  return { root, dir }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const read = (path: string) => ({ name: 'fs.read', args: { path } })
const write = (path: string, content = 'updated') => ({ name: 'fs.write', args: { path, content } })
const exec = (command: string) => ({ name: 'sandbox.exec', args: { command } })
const opts = {
  baseURL: 'https://example.test/v1',
  model: 'fixture',
  apiKey: 'fixture',
  grants: ['fs.read', 'fs.write'],
}
test('the SDK binds a trusted root, reviews then persists changes without a live model', async () => {
  const { root } = workspace()
  const replies = [
    {
      finish_reason: 'tool_calls',
      message: {
        tool_calls: [
          {
            type: 'function',
            id: 'a',
            function: { name: 'fs_write', arguments: JSON.stringify(write('note').args) },
          },
        ],
      },
    },
    { finish_reason: 'stop', message: { content: 'done' } },
  ]
  const transport = vi.fn<typeof fetch>(async () => Response.json({ choices: [replies.shift()] }))
  const agent = createFriday({ ...opts, root, transport })
  const pending = await agent.run('write')
  expect(pending.approval).toMatchObject(write('note'))
  expect(readdirSync(root)).toEqual([])
  const result = await agent.approve('tool-1', pending.approval!)
  expect(result.status).toBe('completed')
  expect(readdirSync(root)).toEqual(['note'])
  expect(readFileSync(root + '/note', 'utf8')).toBe('updated')
  expect(transport).toHaveBeenCalledTimes(2)
})
function setup(root: string, allow = false) {
  const body = new adapters.LocalBody({ scope, root, exec: allow })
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
  async function run(req: BodyRequest, signal = new AbortController().signal) {
    const out = []
    for await (const e of body.execute(req, signal)) out.push(e)
    return out.at(-1)
  }
  async function result(action: BodyRequest['action']) {
    const event = await run(request(action))
    if (event?.type !== 'completed') throw Error('failed')
    return event.result
  }
  return { body, request, run, result }
}
test('local calls are bound, idempotent, inspectable and closed with the session', async () => {
  const { root } = workspace()
  const { body, run, request, result } = setup(root)
  expect(await body.capabilities(scope)).toEqual([
    'fs.read',
    'fs.write',
    'fs.edit',
    'fs.apply_patch',
    'fs.grep',
    'fs.glob',
    'fs.list',
  ])
  await expect(body.capabilities({ ...scope, session: 'other' })).rejects.toThrow('DENIED')
  const req = request(write('src/note'))
  const key = req.executionId
  expect(await body.inspect(key)).toMatchObject({ status: 'unknown' })
  await expect(run({ ...req, bodyId: 'another' })).rejects.toThrow('DENIED')
  await expect(run({ ...req, scope: { ...scope, tenant: 'other' } })).rejects.toThrow('DENIED')
  await expect(result(exec('true'))).rejects.toThrow('DENIED')
  expect(await run(req)).toMatchObject({ type: 'completed', result: 'written' })
  expect(await body.inspect(key)).toEqual({
    executionId: key,
    status: 'completed',
    result: 'written',
  })
  const file = root + '/src/note'
  expect(statSync(file).mode & 0o777).toBe(0o600)
  chmodSync(file, 0o750)
  writeFileSync(file, 'external')
  await run(req)
  expect(await result(read('src/note'))).toBe('external')
  await expect(run({ ...req, action: write('other') })).rejects.toThrow('CONFLICT')
  expect(await result(write('src/note', 'changed'))).toBe('written')
  expect(statSync(file).mode & 0o777).toBe(0o750)
  expect(readFileSync(file, 'utf8')).toBe('changed')
  expect(await result(read('missing'))).toBe('NOT_FOUND')
  expect(await result(read('absent/file'))).toBe('NOT_FOUND')
  const cancelled = request(write('never'))
  await body.cancel(cancelled.executionId)
  expect(await run(cancelled)).toMatchObject({ type: 'failed' })
  await expect(run(request(read('src/note')), AbortSignal.abort())).rejects.toThrow()
  await body.close()
  await expect(result(read('src/note'))).rejects.toThrow('CLOSED')
  await expect(body.capabilities(scope)).rejects.toThrow('CLOSED')
})
test('reject traversal, links, special and secret paths and oversized or binary data', async () => {
  const { dir, root } = workspace()
  const { result, run, request } = setup(root)
  for (const path of ['../outside', '/etc/passwd', 'bad\\name', './foo', 'a//b', 'a\0b', '..'])
    expect(await run(request(read(path)))).toMatchObject({
      type: 'failed',
      outcome: 'not_applied',
      code: 'INVALID_ARGUMENTS',
    })
  symlinkSync('..', root + '/alias')
  symlinkSync('../outside', root + '/link')
  linkSync(dir + '/outside', root + '/hard')
  mkdirSync(root + '/folder')
  writeFileSync(root + '/large', 'x'.repeat(24577))
  writeFileSync(root + '/binary', 'x\0y')
  writeFileSync(root + '/.env', 'private')
  for (const path of [
    '.git/config',
    '.env',
    'lib/.env.local',
    'id_rsa',
    'key.PEM',
    'alias/outside',
    'link',
    'hard',
    'folder',
    'binary',
    'large/a',
  ]) {
    for (const action of [read(path), write(path)])
      expect(await result(action)).toBe('ACCESS_DENIED')
  }
  expect(await result(read('large'))).toContain('[truncated; use offset and limit to read more]')
  expect(await result(write('large'))).toBe('ACCESS_DENIED')
  expect(readFileSync(dir + '/outside', 'utf8')).toBe('private')
  expect(readFileSync(root + '/.env', 'utf8')).toBe('private')
  expect(() => setup('/')).toThrow('INVALID_ROOT')
  expect(() => setup(root + '/large')).toThrow('INVALID_ROOT')
  renameSync(root, dir + '/moved')
  mkdirSync(root)
  expect(await result(write('outside'))).toBe('ACCESS_DENIED')
  expect(readdirSync(root)).toEqual([])
})
test('legacy SDK fixtures never silently grant host access', () => {
  for (const key of ['files', 'env'])
    expect(() => createFriday({ ...opts, [key]: {} })).toThrow('EXPLICIT_BODY_REQUIRED')
  expect(() => createFriday({ ...opts, scope: { ...scope, tenant: 'foreign' } })).toThrow(
    'EXPLICIT_BODY_REQUIRED',
  )
  expect(() =>
    createFriday({
      ...opts,
      tools: [{ name: 'sandbox.exec', fields: ['command'], write: false, approval: false }],
    }),
  ).toThrow('INVALID_BODY_TOOL')
})

import * as fs from 'node:fs'
vi.mock('node:fs', { spy: true })
test('a replaced descriptor or changed destination aborts without leftover staging files', async () => {
  const { root, dir } = workspace()
  writeFileSync(root + '/a', 'original')
  const { result } = setup(root)
  vi.mocked(fs.fstatSync).mockReturnValueOnce(statSync(dir + '/outside'))
  expect(await result(read('a'))).toBe('ACCESS_DENIED')
  const real = await vi.importActual<typeof fs>('node:fs')
  vi.mocked(fs.writeFileSync).mockImplementationOnce(() =>
    real.writeFileSync(root + '/a', 'external edit'),
  )
  expect(await result(write('a'))).toBe('ACCESS_DENIED')
  expect(readFileSync(root + '/a', 'utf8')).toBe('external edit')
  expect(readdirSync(root)).toEqual(['a'])
})
test('strict text checks the descriptor and short reads fail closed', async () => {
  const { root, dir } = workspace()
  writeFileSync(root + '/a', 'original')
  const { result } = setup(root)
  vi.mocked(fs.fstatSync).mockReturnValueOnce(statSync(dir + '/outside'))
  expect(await result(write('a'))).toBe('ACCESS_DENIED')
  vi.mocked(fs.readSync).mockReturnValueOnce(0)
  expect(await result(read('a'))).toBe('ACCESS_DENIED')
})
test('local execution is opt-in and never inherits the model environment', async () => {
  const { root } = workspace()
  const { body, result } = setup(root, true)
  expect(await body.capabilities(scope)).toContain('sandbox.exec')
  vi.stubEnv('FRIDAY_API_KEY', 'private-test-only')
  try {
    expect(
      await result(exec('printf "%s" "${FRIDAY_API_KEY-unset}"; printf "ok" > test.txt; exit 2')),
    ).toBe('unset\nexit=2')
    expect(readFileSync(root + '/test.txt', 'utf8')).toBe('ok')
  } finally {
    vi.unstubAllEnvs()
  }
})
test('a malformed exec grant cannot enable host commands', async () => {
  const { root } = workspace()
  const { body } = setup(root, 'false' as unknown as boolean)
  expect(await body.capabilities(scope)).not.toContain('sandbox.exec')
})
test('a directory swapped after staging does not redirect a write', async () => {
  const { root, dir } = workspace()
  const { result } = setup(root)
  mkdirSync(root + '/src')
  const real = await vi.importActual<typeof fs>('node:fs')
  vi.mocked(fs.writeFileSync).mockImplementationOnce((fd, content) => {
    real.writeFileSync(fd, content)
    renameSync(root + '/src', root + '/moved')
    symlinkSync('..', root + '/src')
    const [temp] = readdirSync(root + '/moved')
    real.writeFileSync(dir + '/' + temp, 'other')
  })
  expect(await result(write('src/redirected'))).toBe('ACCESS_DENIED')
  expect(readdirSync(dir)).not.toContain('redirected')
  expect(readdirSync(dir).some((n) => n.startsWith('.friday-'))).toBe(true)
})

test('directory inspections stay within the project and reject symlink components', async () => {
  const { root } = workspace()
  const { result } = setup(root, true)
  mkdirSync(root + '/src')
  writeFileSync(root + '/src/readme', 'ok')
  symlinkSync('../..', root + '/src/link')
  expect(await result(exec('ls -1 src'))).toContain('readme')
  expect(await result(exec('ls -1 src/link/'))).toContain('ACCESS_DENIED')
  expect(await result(exec('ls -1 src/link/repo'))).toContain('ACCESS_DENIED')
})
test('git status inspects a disposable repo without refreshing the index or invoking repository programs', async () => {
  const { root } = workspace()
  const { result } = setup(root, true)
  expect(await result(exec('git init -q'))).toContain('exit=0')
  writeFileSync(root + '/new.txt', 'new')
  expect(await result(exec('git status --short'))).toBe('?? new.txt\n\nexit=0')
  expect(readdirSync(root + '/.git')).not.toContain('index')
  expect(await result(exec('git config core.fsmonitor ./monitor'))).toContain('exit=0')
  writeFileSync(root + '/monitor', '#!/bin/sh\ntouch ran\n', { mode: 0o700 })
  expect(await result(exec('git status -sb'))).toContain('?? new.txt')
  expect(readdirSync(root)).not.toContain('ran')
  expect(await result(exec('git config filter.fixture.clean cat'))).toContain('exit=0')
  expect(await result(exec('git status'))).toContain('ACCESS_DENIED')
})

test('long output is shortened for the model and kept in a private file until the session closes', async () => {
  const { root } = workspace()
  const { body, result } = setup(root, true)
  const short = await result(exec('printf ok; exit 3'))
  expect(short).toBe('ok\nexit=3')
  const long = await result(
    exec('echo first; head -c 90000 /dev/zero | tr "\\0" x; echo; echo last'),
  )
  expect(long.length).toBeLessThan(25000)
  expect(long).toMatch(/^first\nx+\n\[\d+ bytes omitted\. Full output: /)
  expect(long).toMatch(/x\nlast\n\nexit=0$/)
  const path = /Full output: (\S+)/.exec(long)![1]!
  expect(readFileSync(path, 'utf8')).toBe('first\n' + 'x'.repeat(90000) + '\nlast\n')
  expect(statSync(path).mode & 0o777).toBe(0o600)
  // The model can read the rest with its own terminal tool.
  expect(await result(exec('tail -n 1 ' + path))).toBe('last\n\nexit=0')
  await body.close()
  expect(() => statSync(path)).toThrow()
})
test('a cut never leaves half a character', async () => {
  const { root } = workspace()
  const { body, result } = setup(root, true)
  writeFileSync(root + '/text', 'a' + '汉'.repeat(20000))
  const output = await result(exec('cat text'))
  expect(output).toContain('bytes omitted')
  expect(output).not.toContain('\uFFFD')
  await body.close()
})
test('a killed command reports its signal and a background child does not hold the call', async () => {
  const { root } = workspace()
  const { body, result } = setup(root, true)
  expect(await result(exec('echo a; kill -9 $$'))).toBe('a\n\nexit=137')
  const started = performance.now()
  expect(await result(exec('sleep 20 & echo started'))).toMatch(
    /^started\n\n\[A background job is still running\..*\]\nexit=0$/,
  )
  expect(performance.now() - started).toBeLessThan(10000)
  await body.close()
})
