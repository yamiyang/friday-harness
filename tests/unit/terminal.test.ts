import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { main } from '@friday/cli'

const host = vi.hoisted(() => ({
  argv: ['node', 'friday'],
  exitCode: -1,
  once: vi.fn(),
  off: vi.fn(),
  cwd: () => '/project',
  env: {
    FRIDAY_BASE_URL: 'https://example.test',
    FRIDAY_MODEL: 'm',
    FRIDAY_API_KEY: 'fake-example',
  },
  stdin: { isTTY: true },
  stdout: { isTTY: true, write: vi.fn() },
  stderr: { isTTY: true, write: vi.fn() },
}))
const disk = vi.hoisted(() => ({
  readFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  renameSync: vi.fn(),
  rmSync: vi.fn(),
  writeFileSync: vi.fn(),
}))
const prompt = vi.hoisted(() => ({ once: vi.fn(), question: vi.fn(), close: vi.fn() }))
vi.mock('node:process', () => ({ default: host }))
vi.mock('node:os', () => ({ homedir: () => '/fake-home' }))
vi.mock('node:fs', () => disk)
vi.mock('node:readline', () => ({ createInterface: () => prompt }))
beforeEach(() => {
  vi.resetAllMocks()
  lifecycle.close.mockResolvedValue(undefined)
  host.exitCode = -1
  host.stdin.isTTY = host.stdout.isTTY = host.stderr.isTTY = true
  disk.readFileSync.mockImplementation(() => {
    throw Object.assign(Error(), { code: 'ENOENT' })
  })
})
test('init creates a private directory and file with exclusive creation', async () => {
  host.argv = ['node', 'friday', 'init']
  await main()
  expect(disk.mkdirSync).toHaveBeenCalledWith('/fake-home/.friday', {
    recursive: true,
    mode: 0o700,
  })
  expect(disk.writeFileSync).toHaveBeenCalledWith(
    '/fake-home/.friday/config.json',
    expect.stringContaining('FRIDAY_API_KEY'),
    { mode: 0o600, flag: 'wx' },
  )
  expect(host.stdout.write).toHaveBeenCalled()
  expect(host.exitCode).toBe(0)
})
test('permission errors cannot fall through to environment configuration', async () => {
  disk.readFileSync.mockImplementation(() => {
    throw Object.assign(Error(), { code: 'EACCES' })
  })
  host.argv = ['node', 'friday', 'init']
  await main()
  expect(host.stderr.write).toHaveBeenCalledWith('CONFIG_IO\n')
  expect(host.exitCode).toBe(2)
  expect(disk.writeFileSync).not.toHaveBeenCalled()
})
test('existing profile is read without changing it', async () => {
  disk.readFileSync.mockReturnValue('{}')
  host.argv = ['node', 'friday', 'init']
  await main()
  expect(disk.readFileSync).toHaveBeenCalledWith('/fake-home/.friday/config.json', 'utf8')
  expect(host.stderr.write).toHaveBeenCalledWith('CONFIG_EXISTS\n')
  expect(disk.writeFileSync).not.toHaveBeenCalled()
})
test('a fresh interactive prompt closes on an answer', async () => {
  host.argv = ['node', 'friday', 'chat']
  prompt.question.mockImplementation((_text, cb) => cb('/exit'))
  await main()
  expect(lifecycle.diskBody).toHaveBeenCalledWith(
    expect.objectContaining({ root: '/project', exec: true }),
  )
  expect(lifecycle.close).toHaveBeenCalledOnce()
  expect(prompt.close).toHaveBeenCalledOnce()
  expect(host.exitCode).toBe(0)
})
test('a review closes its prompt at the time limit', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  host.argv = ['node', 'friday', 'chat']
  lifecycle.capabilities.mockResolvedValue(['fs.write'])
  const transport = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              {
                type: 'function',
                id: '1',
                function: { name: 'fs_write', arguments: '{"path":"package.json","content":"v"}' },
              },
            ],
          },
        },
      ],
    }),
  )
  vi.stubGlobal('fetch', transport)
  onTestFinished(() => void vi.unstubAllGlobals())
  let closed = () => {}
  prompt.once.mockImplementation((_name, cb) => (closed = cb))
  prompt.close.mockImplementation(() => closed())
  const answers = ['write', undefined, '/exit']
  prompt.question.mockImplementation((_text, cb) => {
    const answer = answers.shift()
    if (answer) cb(answer)
  })
  const running = main()
  await vi.advanceTimersByTimeAsync(999 * 60000)
  await running
  expect(answers).toHaveLength(0)
  expect(host.exitCode).toBe(0)
})
test('EOF closes the chat without submitting another turn', async () => {
  host.argv = ['node', 'friday', 'chat']
  prompt.once.mockImplementation((name, cb) => {
    if (name === 'close') cb()
  })
  await main()
  expect(host.exitCode).toBe(0)
})
test.each(['stdin', 'stdout', 'stderr'] as const)(
  'redirected %s disables approval prompts',
  async (stream) => {
    host[stream].isTTY = false
    host.argv = ['node', 'friday', 'chat']
    await main()
    expect(host.exitCode).toBe(2)
    expect(prompt.question).not.toHaveBeenCalled()
  },
)

const lifecycle = vi.hoisted(() => ({
  start: vi.fn(),
  close: vi.fn(),
  local: vi.fn(),
  diskBody: vi.fn(),
  capabilities: vi.fn(),
  ssh: vi.fn(),
  readPolicy: vi.fn(),
  savePolicy: vi.fn(),
}))
vi.mock('@friday/body', () => ({
  BodyError: class extends Error {},
  builtinBodies: [
    { name: 'local', type: 'local' },
    { name: 'docker', type: 'docker' },
  ],
  needsReview: () => true,
  parseRegistry: () => ({ entries: [], selected: 'local' }),
  LocalBody: class {
    id = 'local@1:fixture'
    close = lifecycle.close
    capabilities = lifecycle.capabilities
    constructor(options: unknown) {
      lifecycle.diskBody(options)
    }
  },
  serveDocker: lifecycle.start,
  connectDocker: lifecycle.local,
  connectSSH: lifecycle.ssh,
  sshTarget: () => true,
  createLocalPolicy: (relationship: string) => ({ relationship }),
  localPolicyActive: () => true,
  readLocalPolicy: lifecycle.readPolicy,
  saveLocalPolicy: lifecycle.savePolicy,
}))
test.each(['SIGTERM', 'SIGINT', 'ttl'])(
  'standalone worker closes on %s without a model profile',
  async (reason) => {
    vi.useFakeTimers()
    try {
      host.argv = ['node', 'friday', 'worker']
      lifecycle.start.mockResolvedValue({ port: 8787, close: lifecycle.close })
      const once = vi.fn()
      const off = vi.fn()
      Object.assign(host, { once, off })
      const running = main()
      await vi.advanceTimersByTimeAsync(1)
      expect(lifecycle.start).toHaveBeenCalledOnce()
      expect(disk.readFileSync).not.toHaveBeenCalled()
      expect(host.stdout.write).toHaveBeenCalledWith(expect.stringContaining('127.0.0.1:8787'))
      if (reason === 'ttl') await vi.advanceTimersByTimeAsync(3600000)
      else once.mock.calls.find((c) => c[0] === reason)![1]()
      await running
      expect(off).toHaveBeenCalledTimes(2)
      expect(lifecycle.close).toHaveBeenCalledOnce()
      expect(host.exitCode).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  },
)
test('worker startup failure is redacted', async () => {
  host.argv = ['node', 'friday', 'worker']
  lifecycle.start.mockRejectedValue(Error('sensitive'))
  await main()
  expect(host.stderr.write).toHaveBeenCalledWith('WORKER_ERROR\n')
  expect(host.exitCode).toBe(2)
})
test('store defaults separately by private atomic rename', async () => {
  host.argv = ['node', 'friday', 'body', 'use', 'docker']
  await main()
  expect(host.exitCode).toBe(0)
  expect(disk.readFileSync).toHaveBeenCalledWith('/fake-home/.friday/bodies.json', 'utf8')
  const [path, value, opts] = disk.writeFileSync.mock.calls[0]!
  expect(JSON.parse(value).selected).toBe('docker')
  expect(opts).toEqual({ flag: 'wx', mode: 0o600 })
  expect(disk.renameSync).toHaveBeenCalledWith(path, '/fake-home/.friday/bodies.json')
})
test('the LocalBody mode is read and saved for this account', async () => {
  host.argv = ['node', 'friday', 'body', 'mode', 'private']
  await main()
  expect(host.exitCode).toBe(0)
  expect(lifecycle.savePolicy).toHaveBeenCalledWith(
    '/fake-home',
    { relationship: 'private' },
    undefined,
    undefined,
  )
  lifecycle.readPolicy.mockReturnValue({ relationship: 'private' })
  host.argv = ['node', 'friday', 'body', 'mode', '--json', '--being', 'River']
  await main()
  expect(lifecycle.readPolicy).toHaveBeenCalledWith('/fake-home', 'River', undefined)
  expect(host.stdout.write).toHaveBeenLastCalledWith(expect.stringContaining('private'))
})
test('failed registry writes clean up the private temporary file', async () => {
  host.argv = ['node', 'friday', 'body', 'use', 'docker']
  disk.renameSync.mockImplementation(() => {
    throw Error('private')
  })
  await main()
  expect(host.exitCode).toBe(2)
  expect(disk.rmSync).toHaveBeenCalledOnce()
  expect(host.stderr.write).toHaveBeenCalledWith('REGISTRY_IO\n')
})
import { MockBody } from '@friday/testkit'
test.each(['docker', 'ssh'])(
  'open a temporary %s workspace on the terminal host and dispose it on normal exit',
  async (kind) => {
    host.argv = ['node', 'friday', 'chat', ...(kind === 'ssh' ? ['--ssh', 'build'] : ['--docker'])]
    const once = vi.fn(),
      off = vi.fn()
    Object.assign(host, { once, off })
    prompt.question.mockImplementation((_q, cb) => cb('/exit'))
    const launch = kind === 'ssh' ? lifecycle.ssh : lifecycle.local
    launch.mockResolvedValue({ body: new MockBody(), close: lifecycle.close })
    await main()
    expect(host.exitCode).toBe(0)
    expect(launch).toHaveBeenCalledOnce()
    expect(lifecycle.close).toHaveBeenCalledOnce()
    expect(off).toHaveBeenCalledTimes(2)
  },
)
test.each(['SIGTERM', 'SIGINT'])(
  '%s cleans up before exiting during an interactive prompt',
  async (sig) => {
    host.argv = ['node', 'friday', 'chat', '--docker']
    const once = vi.fn(),
      off = vi.fn(),
      exit = vi.fn()
    Object.assign(host, { once, off, exit })
    lifecycle.local.mockResolvedValue({ body: new MockBody(), close: lifecycle.close })
    prompt.question.mockImplementation((_q, cb) => {
      once.mock.calls.find((c) => c[0] === sig)![1]()
      cb('/exit')
    })
    await main()
    expect(lifecycle.close).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(sig === 'SIGTERM' ? 143 : 130)
  },
)
