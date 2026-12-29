import { test, expect, vi } from 'vitest'
import { runCLI, type ConsoleIO } from '@friday/cli'

function fixture() {
  let storage: string | undefined
  const out = vi.fn(),
    err = vi.fn()
  const io: ConsoleIO = {
    env: {},
    interactive: false,
    now: () => 0,
    readConfig: vi.fn(),
    saveConfig: vi.fn(),
    ask: vi.fn(),
    readBodies: () => storage,
    saveBodies: (value) => {
      storage = value
    },
    write: out,
    error: err,
  }
  async function run(...args: string[]) {
    out.mockClear()
    err.mockClear()
    const code = await runCLI(args, io)
    expect(io.readConfig).not.toHaveBeenCalled()
    return {
      code,
      out: out.mock.calls.map((c) => c[0]).join(''),
      err: err.mock.calls.map((c) => c[0]).join(''),
    }
  }
  return {
    io,
    run,
    stored: () => storage,
    seed: (text: string) => {
      storage = text
    },
  }
}
test('one command reference covers global and nested help and version', async () => {
  const { run } = fixture()
  expect((await run('--help')).out).toContain('friday body')
  expect((await run('--version')).out).toMatch(/^\d+\.\d+\.\d+/)
  expect(await run('-V')).toEqual(await run('--version'))
  for (const cmd of ['run', 'chat', 'body', 'worker', 'init', 'doctor']) {
    const named = await run('help', cmd)
    expect(named.out).toContain('Usage: friday ' + cmd)
    expect(await run(cmd, '--help')).toEqual(named)
  }
  expect((await run('body', 'add', '-h')).out).toContain('body add <name> --ssh')
  expect(await run('help', 'body', 'add')).toEqual(await run('body', 'add', '--help'))
  expect(await run('body')).toEqual(await run('body', '--help'))
})
test('add never switches the default, use persists and removal requires explicit reselection', async () => {
  const { run, stored } = fixture()
  expect((await run('body', 'add', 'build', '--ssh', 'dev@build-box')).code).toBe(0)
  const initial = stored()
  expect(JSON.parse(initial!)).toMatchObject({ version: 1, selected: 'local' })
  expect((await run('body', 'list')).out).toContain('dev@build-box')
  expect((await run('body', 'add', 'build', '--ssh', 'other')).err).toContain('BODY_EXISTS')
  expect(stored()).toBe(initial)
  expect((await run('body', 'use', 'build')).code).toBe(0)
  const info = JSON.parse((await run('--json', 'body', 'show')).out)
  expect(info).toEqual({ name: 'build', type: 'ssh', target: 'dev@build-box', active: true })
  expect((await run('body', 'remove', 'build')).err).toContain('BODY_IN_USE')
  expect((await run('body', 'use', 'local')).code).toBe(0)
  expect((await run('body', 'remove', 'build', '--json')).code).toBe(0)
  expect((await run('body', 'show', 'build')).err).toContain('BODY_NOT_FOUND')
  const list = JSON.parse((await run('body', 'list', '--json')).out)
  expect(list.map((e: { name: string }) => e.name)).toEqual(['local', 'docker', 'remote'])
  expect((await run('body', 'show', 'docker')).out).toContain('docker')
})
test('a custom Docker entry can pin a local image ID', async () => {
  const { run } = fixture()
  const image = 'sha256:' + '1'.repeat(64)
  expect((await run('body', 'add', 'node', '--docker', '--image', image)).code).toBe(0)
  expect(JSON.parse((await run('body', 'show', 'node', '--json')).out)).toMatchObject({
    type: 'docker',
    image,
  })
})
test.each([
  '-oProxyCommand=a',
  'dev host',
  'a@-bad',
  'git@dev;echo',
  'ssh://a:b@host',
  'user@@host',
  'host:123',
  'x\ny',
  '',
])('reject unsafe SSH target %#', async (target) => {
  const { run, stored } = fixture()
  expect((await run('body', 'add', 'dev', '--ssh', target)).code).toBe(2)
  expect(stored()).toBeUndefined()
})
test.each([
  'body add mock --ssh x',
  'body add ../foo --ssh x',
  'body add x --docker --ssh x',
  'body add x --image bad --docker',
  'body remove docker',
  'body show bad name',
  'body use missing',
  'body add x',
  'body add x --ssh a --ssh b',
  'body list --model x',
  'body xyz',
  'worker --body x',
  'run --body x --docker hello',
  'run --docker --remote hello',
  'chat --ssh foo --ssh bar',
  'chat --json',
  'doctor --body mock',
  'help missing',
  'run --model a --model b go',
  '--version --json',
])('reject invalid grammar or target %s', async (line) => {
  const { run, stored } = fixture()
  expect((await run(...line.split(' '))).code).toBe(2)
  expect(stored()).toBeUndefined()
})
test.each([
  '{',
  'null',
  '{}',
  '{"version":9}',
  JSON.stringify({
    version: 1,
    selected: 'mock',
    entries: [{ name: 'x', type: 'ssh', target: 'bad host' }],
  }),
  JSON.stringify({ version: 1, selected: 'x', entries: [] }),
])('corrupt registry never changes %#', async (initial) => {
  const { run, seed, stored } = fixture()
  seed(initial)
  const r = await run('body', 'list', '--json')
  expect(r.code).toBe(2)
  expect(JSON.parse(r.out).output).toBe('INVALID_REGISTRY')
  expect(stored()).toBe(initial)
})
test('unknown commands emit a single machine error, never echo arguments', async () => {
  const { run } = fixture()
  const r = await run('body', 'unknown', 'private', '--json')
  expect(r.err).toBe('')
  expect(JSON.parse(r.out)).toEqual({ status: 'failed', output: 'USAGE' })
})
test.each([
  { name: 'a', type: 'bogus' },
  { name: 8, type: 'docker' },
  { name: 'a', type: 'docker', target: 'foo' },
  { name: 'a', type: 'ssh', target: 'host', token: 'private' },
  { name: 'a', type: 'docker', image: 55 },
])('reject malformed persisted body %#', async (entry) => {
  const f = fixture()
  f.seed(JSON.stringify({ version: 1, selected: 'mock', entries: [entry] }))
  expect((await f.run('body', 'list')).err).toContain('INVALID_REGISTRY')
})
test('reject duplicate persisted names', async () => {
  const f = fixture()
  f.seed(
    JSON.stringify({
      version: 1,
      selected: 'mock',
      entries: Array(2).fill({ name: 'x', type: 'docker' }),
    }),
  )
  expect((await f.run('body', 'list')).err).toContain('INVALID_REGISTRY')
})

test('local is the default, mock is not selectable and legacy selections migrate in memory', async () => {
  const { run, seed, stored } = fixture()
  const local = { type: 'local', name: 'local', active: true }
  expect(JSON.parse((await run('body', 'show', '--json')).out)).toEqual(local)
  expect((await run('body', 'use', 'mock')).code).toBe(2)
  expect((await run('body', 'add', 'local', '--docker')).code).toBe(2)
  expect((await run('chat', '--local', '--docker')).code).toBe(2)
  expect((await run('help', 'run')).out).toContain('--local')
  const legacy = JSON.stringify({
    version: 1,
    selected: 'mock',
    entries: [{ name: 'build', type: 'ssh', target: 'build' }],
  })
  seed(legacy)
  expect(JSON.parse((await run('body', 'show', '--json')).out)).toEqual(local)
  expect(stored()).toBe(legacy)
  expect((await run('body', 'use', 'build')).code).toBe(0)
  expect(JSON.parse(stored()!).selected).toBe('build')
})
