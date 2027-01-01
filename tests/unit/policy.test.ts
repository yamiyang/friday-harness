import { afterEach, expect, test, vi } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import {
  createLocalPolicy,
  localPolicyActive,
  readLocalPolicy,
  saveLocalPolicy,
  type LocalPolicy,
} from '@friday/body'
import { runCLI, type ConsoleIO } from '@friday/cli'
import { MockBody } from '@friday/testkit'

const homes: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function directory() {
  const home = mkdtempSync('.policy-')
  homes.push(home)
  return home
}
const path = (home: string) => home + '/.friday/local-body.json'
function seed(value: unknown) {
  const home = directory()
  mkdirSync(home + '/.friday')
  writeFileSync(path(home), typeof value === 'string' ? value : JSON.stringify(value), {
    mode: 0o600,
  })
  return home
}

test('a saved mode survives a new process and stays private to the account', () => {
  const home = directory()
  expect(readLocalPolicy(home)).toEqual({ relationship: 'shared' })
  for (const policy of [
    createLocalPolicy('private', undefined),
    createLocalPolicy('borrowed', 8, 1000),
    createLocalPolicy('shared', undefined),
  ]) {
    saveLocalPolicy(home, policy)
    expect(readLocalPolicy(home)).toEqual(policy)
  }
  expect(statSync(path(home)).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(path(home), 'utf8'))).toEqual({
    version: 1,
    relationship: 'shared',
  })
  expect(readdirSync(home + '/.friday')).toEqual(['local-body.json'])
})
test('each Being keeps its own mode and none inherits the setting of Friday Harness', () => {
  const home = directory()
  saveLocalPolicy(home, { relationship: 'private' })
  for (const name of ['River', '小满', '../River', '']) {
    expect(readLocalPolicy(home, name)).toEqual({ relationship: 'shared' })
    saveLocalPolicy(home, { relationship: 'borrowed', expiresAt: name.length }, name)
  }
  saveLocalPolicy(home, { relationship: 'shared' }, 'River')
  expect(readLocalPolicy(home)).toEqual({ relationship: 'private' })
  expect(readLocalPolicy(home, 'River')).toEqual({ relationship: 'shared' })
  expect(readLocalPolicy(home, '小满')).toEqual({ relationship: 'borrowed', expiresAt: 2 })
  const dir = home + '/.friday/local-body/'
  const files = readdirSync(dir)
  expect(files).toHaveLength(4)
  expect(readdirSync(home + '/.friday').sort()).toEqual(['local-body', 'local-body.json'])
  const [first, second] = files as [string, string]
  writeFileSync(dir + first, readFileSync(dir + second))
  const failures = ['River', '小满', '../River', ''].filter((name) => {
    try {
      readLocalPolicy(home, name)
      return false
    } catch {
      return true
    }
  })
  expect(failures).toHaveLength(1)
})
test('another Body stays closed until lent and a reused name grants nothing', () => {
  const home = directory()
  const build = { name: 'build', type: 'ssh' as const, target: 'dev@one' }
  const local = { name: 'local', type: 'local' as const }
  expect(readLocalPolicy(home, 'River', build)).toEqual({ relationship: 'none' })
  expect(localPolicyActive({ relationship: 'none' })).toBe(false)
  saveLocalPolicy(home, { relationship: 'private' }, 'River', build)
  expect(readLocalPolicy(home, 'River', build)).toEqual({ relationship: 'private' })
  expect(readLocalPolicy(home, 'Alex', build).relationship).toBe('none')
  expect(readLocalPolicy(home, undefined, build).relationship).toBe('none')
  expect(readLocalPolicy(home, 'River', { ...build, target: 'dev@two' }).relationship).toBe('none')
  expect(readLocalPolicy(home, 'River', local).relationship).toBe('shared')
  saveLocalPolicy(home, createLocalPolicy('none', undefined), 'River', local)
  expect(readLocalPolicy(home, 'River')).toEqual({ relationship: 'none' })
  const file = home + '/.friday/body-access/' + readdirSync(home + '/.friday/body-access')[0]
  writeFileSync(file, readFileSync(file, 'utf8').replace('"build"', '"other"'))
  expect(() => readLocalPolicy(home, 'River', build)).toThrow('INVALID_LOCAL_POLICY')
})
test('only a bounded lease can be borrowed and it ends at its deadline', () => {
  const lease = createLocalPolicy('borrowed', 2, 1000)
  expect(lease).toEqual({ relationship: 'borrowed', expiresAt: 7201000 })
  expect(localPolicyActive(lease, 7200999)).toBe(true)
  expect(localPolicyActive(lease, 7201000)).toBe(false)
  expect(localPolicyActive(lease)).toBe(false)
  expect(localPolicyActive({ relationship: 'private' })).toBe(true)
  for (const [mode, hours] of [
    ['borrowed', undefined],
    ['borrowed', 0],
    ['borrowed', 1.5],
    ['borrowed', 721],
    ['borrowed', '8'],
    ['private', 8],
    ['shared', 8],
    ['owner', undefined],
  ])
    expect(() => createLocalPolicy(mode, hours)).toThrow('INVALID_LOCAL_POLICY')
})
test.each([
  '{',
  'null',
  { relationship: 'private' },
  { version: 2, relationship: 'private' },
  { version: 1, relationship: 'admin' },
  { version: 1, relationship: 'borrowed' },
  { version: 1, relationship: 'private', expiresAt: 5 },
  ' '.repeat(5000),
])('an invalid saved mode never falls back to access %#', (value) => {
  expect(() => readLocalPolicy(seed(value))).toThrow('INVALID_LOCAL_POLICY')
})
test('a file another account can edit, or a link, is not trusted', () => {
  const home = seed({ version: 1, relationship: 'private' })
  chmodSync(path(home), 0o666)
  expect(() => readLocalPolicy(home)).toThrow('INVALID_LOCAL_POLICY')
  const linked = directory()
  mkdirSync(linked + '/.friday')
  symlinkSync('../../' + path(home), path(linked))
  expect(() => readLocalPolicy(linked)).toThrow('INVALID_LOCAL_POLICY')
})
test('a failed save keeps no temporary file', () => {
  const home = directory()
  mkdirSync(path(home), { recursive: true })
  expect(() => saveLocalPolicy(home, { relationship: 'shared' })).toThrow()
  expect(readdirSync(home + '/.friday')).toEqual(['local-body.json'])
})

function call(name: string, args: object) {
  return {
    finish_reason: 'tool_calls',
    message: {
      tool_calls: [
        { type: 'function', id: 'x', function: { name, arguments: JSON.stringify(args) } },
      ],
    },
  }
}
function setup(policy?: LocalPolicy) {
  let saved = policy
  const answers: object[] = []
  const wire = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [answers.shift() ?? { finish_reason: 'stop', message: { content: 'done' } }],
      usage: { completion_tokens: 2, prompt_tokens: 9 },
    }),
  )
  const body = new MockBody()
  const io: ConsoleIO = {
    env: {
      FRIDAY_BASE_URL: 'https://test.example/v1',
      FRIDAY_API_KEY: 'test-token',
      FRIDAY_MODEL: 'm',
    },
    interactive: true,
    now: () => 0,
    readConfig: () => undefined,
    saveConfig: vi.fn(),
    write: vi.fn(),
    error: vi.fn(),
    ask: vi.fn(),
    readPolicy: vi.fn(() => saved ?? { relationship: 'shared' as const }),
    savePolicy: vi.fn((value) => {
      saved = value
    }),
    openBody: vi.fn(async () => ({ body, close: vi.fn() })),
    transport: wire,
  }
  async function run(...args: string[]) {
    vi.mocked(io.write).mockClear()
    vi.mocked(io.error).mockClear()
    const code = await runCLI(args, io)
    const text = (fn: (value: string) => void) =>
      vi
        .mocked(fn)
        .mock.calls.map((c) => c[0])
        .join('')
    return { code, out: text(io.write), err: text(io.error) }
  }
  return { io, run, answers, body, wire }
}
test('body mode shows and saves each relationship without a model profile', async () => {
  const { io, run } = setup()
  expect((await run('help', 'body', 'mode')).out).toContain('Friday Harness')
  expect((await run('body', 'mode')).out).toMatch(/^shared\nSensitive/)
  expect((await run('body', 'mode', 'private')).out).toMatch(/^private\nEvery action runs without/)
  expect(io.savePolicy).toHaveBeenLastCalledWith({ relationship: 'private' }, undefined, undefined)
  vi.useFakeTimers({ now: 0 })
  expect((await run('body', 'mode', 'borrowed', '--hours', '2')).out).toContain(
    'borrowed · until 1970-01-01T02:00:00.000Z',
  )
  expect(JSON.parse((await run('body', 'mode', '--json')).out)).toEqual({
    relationship: 'borrowed',
    expiresAt: 7200000,
    active: true,
  })
  vi.setSystemTime(7200000)
  expect((await run('body', 'mode')).out).toContain('The lease has ended')
})
test('body mode names one Being and leaves Friday Harness alone', async () => {
  const { io, run } = setup()
  expect((await run('body', 'mode', 'private', '--being', '小满')).out).toMatch(
    /^小满 · private\nEvery action runs without/,
  )
  expect(io.savePolicy).toHaveBeenLastCalledWith({ relationship: 'private' }, '小满', undefined)
  expect(JSON.parse((await run('body', 'mode', '--being', '小满', '--json')).out)).toEqual({
    being: '小满',
    relationship: 'private',
    active: true,
  })
  expect(io.readPolicy).toHaveBeenLastCalledWith('小满', undefined)
  expect((await run('body', 'mode', 'private', '--being', ' ')).code).toBe(2)
  expect((await run('run', 'hi', '--being', '小满')).code).toBe(2)
})
test('body mode names any Body for one Being', async () => {
  const { io, run } = setup()
  const build = { name: 'build', type: 'ssh', target: 'dev@one' }
  io.readBodies = () => JSON.stringify({ version: 1, selected: 'local', entries: [build] })
  const args = ['--being', '小满', '--body', 'build']
  expect((await run('body', 'mode', 'private', ...args)).out).toMatch(/^小满 · build · private\n/)
  expect(io.savePolicy).toHaveBeenLastCalledWith({ relationship: 'private' }, '小满', build)
  expect((await run('body', 'mode', 'none', ...args)).out).toContain('build · none\nNot lent.')
  expect(JSON.parse((await run('body', 'mode', ...args, '--json')).out)).toEqual({
    being: '小满',
    body: 'build',
    relationship: 'none',
    active: false,
  })
  expect((await run('body', 'mode', '--being', '小满', '--body', 'gone')).err).toBe(
    'BODY_NOT_FOUND\n',
  )
  expect((await run('body', 'mode', '--body', 'build')).err).toBe('BEING_REQUIRED\n')
  expect((await run('body', 'mode', 'shared', '--body', 'local')).code).toBe(0)
  await run('body', 'mode', 'none')
  expect(await run('run', 'hi')).toMatchObject({
    code: 2,
    err: expect.stringContaining('LocalBody is not lent'),
  })
  expect((await run('run', 'hi', '--trust')).code).toBe(2)
  expect(io.openBody).not.toHaveBeenCalled()
})
test('invalid modes and failed storage change nothing', async () => {
  const { io, run } = setup()
  for (const args of [['owner'], ['borrowed'], ['private', '--hours', '2'], ['--hours', '2']])
    expect(await run('body', 'mode', ...args)).toMatchObject({
      code: 2,
      err: 'INVALID_LOCAL_POLICY\n',
    })
  expect(io.savePolicy).not.toHaveBeenCalled()
  vi.mocked(io.savePolicy!).mockImplementation(() => {
    throw Error('disk')
  })
  expect(await run('body', 'mode', 'shared')).toMatchObject({ code: 2, err: 'POLICY_IO\n' })
  expect((await run('body', 'mode', 'shared', 'extra')).code).toBe(2)
  expect((await run('run', 'x', '--hours', '2')).code).toBe(2)
})
test('full trust makes Friday the owner and never asks', async () => {
  const { io, run, answers, body } = setup({ relationship: 'private' })
  answers.push(call('fs_write', { path: 'package.json', content: 'v' }))
  expect((await run('run', 'edit')).code).toBe(0)
  expect(io.ask).not.toHaveBeenCalled()
  expect(body.calls).toHaveLength(1)
  expect(io.openBody).toHaveBeenCalledWith(
    expect.objectContaining({ scope: expect.objectContaining({ principal: 'friday' }) }),
  )
})
test.each(['yes', 'no'])('a lease asks before even an ordinary read (%s)', async (reply) => {
  const { io, run, answers, body } = setup({
    relationship: 'borrowed',
    expiresAt: Date.now() + 60000,
  })
  answers.push(call('fs_read', { path: 'README.md' }))
  vi.mocked(io.ask).mockResolvedValue(reply)
  await run('run', 'read')
  expect(io.ask).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('README.md'),
    expect.any(AbortSignal),
  )
  expect(body.calls).toHaveLength(reply === 'yes' ? 1 : 0)
})
test('an ended lease stops before the workspace or the model is reached', async () => {
  const { io, run, wire } = setup({ relationship: 'borrowed', expiresAt: 1 })
  expect(await run('run', 'read')).toMatchObject({
    code: 2,
    err: expect.stringContaining('body mode borrowed --hours N'),
  })
  expect(JSON.parse((await run('run', 'read', '--json')).out).output).toBe('BODY_LEASE_EXPIRED')
  expect((await run('run', 'read', '--trust')).code).toBe(2)
  expect(io.openBody).not.toHaveBeenCalled()
  expect(wire).not.toHaveBeenCalled()
  expect((await run('run', 'hi', '--no-body')).code).toBe(0)
})
test('an unreadable mode stops the run and other targets ignore it', async () => {
  const { io, run } = setup()
  vi.mocked(io.readPolicy!).mockImplementation(() => {
    throw Error('INVALID_LOCAL_POLICY')
  })
  expect(await run('run', 'read')).toMatchObject({ code: 2, err: 'INVALID_LOCAL_POLICY\n' })
  expect((await run('run', 'hi', '--docker')).code).toBe(0)
})
test('chat names the current mode and its deadline', async () => {
  const { io, run } = setup({ relationship: 'borrowed', expiresAt: Date.now() + 60000 })
  vi.mocked(io.ask).mockResolvedValue('/exit')
  expect((await run('chat')).out).toMatch(/LocalBody \(borrowed · current directory · until \d{4}-/)
})
