import { beforeEach, expect, test, vi } from 'vitest'
import { main } from '@friday/cli'

const host = vi.hoisted(() => ({
  argv: ['node', 'friday'],
  exitCode: -1,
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
  writeFileSync: vi.fn(),
}))
const prompt = vi.hoisted(() => ({ once: vi.fn(), question: vi.fn(), close: vi.fn() }))
vi.mock('node:process', () => ({ default: host }))
vi.mock('node:os', () => ({ homedir: () => '/fake-home' }))
vi.mock('node:fs', () => disk)
vi.mock('node:readline', () => ({ createInterface: () => prompt }))
beforeEach(() => {
  vi.resetAllMocks()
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
  expect(prompt.close).toHaveBeenCalledOnce()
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

const lifecycle = vi.hoisted(() => ({ start: vi.fn(), close: vi.fn() }))
vi.mock('@friday/body', () => ({ serveDocker: lifecycle.start }))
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
