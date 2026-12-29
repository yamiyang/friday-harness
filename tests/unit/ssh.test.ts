import { beforeEach, afterEach, test, expect, vi } from 'vitest'
import { connectSSH } from '@friday/body'
const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('node:fs', () => ({ readFileSync: () => Buffer.from('worker fixture') }))
const id = 'docker@1:' + crypto.randomUUID()
const scope = { tenant: 'team', principal: 'me', session: 's', workspace: 'w' }
const options = { scope, target: 'dev@build', agentSocket: '/agent' }
const hello = { id, tools: ['fs.read'] }
const response = (seq: number, value: unknown) => JSON.stringify({ seq, value }) + '\n'
beforeEach(() => spawn.mockReset())
afterEach(() => vi.useRealTimers())
function fake(...replies: string[]) {
  const handlers: Record<string, (arg?: unknown) => void> = {}
  const write = vi.fn(),
    end = vi.fn(() => handlers.close!(0)),
    kill = vi.fn()
  const stdin = {
    write,
    end,
    on: vi.fn((key, cb) => {
      handlers['in' + key] = cb
    }),
  }
  const child = {
    stdin,
    stdout: (async function* () {
      for (const r of replies) yield Buffer.from(r)
    })(),
    on: vi.fn((key, fn) => {
      handlers[key] = fn
    }),
    kill,
  }
  spawn.mockReturnValue(child)
  return { handlers, child, write, end, kill }
}
test('one pinned host and one transient worker, no forwarded model or host credentials', async () => {
  const { write, end } = fake(response(1, hello), response(2, hello))
  const managed = await connectSSH({ ...options, image: 'sha256:' + 'b'.repeat(64), exec: true })
  expect(await managed.body.capabilities({ ...scope, run: 'r' })).toEqual(['fs.read'])
  const [cmd, args, opts] = spawn.mock.calls[0]!
  expect(cmd).toBe('ssh')
  expect(args).toEqual(
    expect.arrayContaining([
      '-T',
      '-oBatchMode=yes',
      '-oStrictHostKeyChecking=yes',
      '-oForwardAgent=no',
      '--',
      'dev@build',
    ]),
  )
  expect(args.at(-1)).not.toContain('dev@build')
  expect(args.at(-1)).toContain('sha256sum')
  expect(opts.shell).toBe(false)
  expect(opts.env).toEqual({ SSH_AUTH_SOCK: '/agent', PATH: '/usr/local/bin:/usr/bin:/bin' })
  expect(write.mock.calls[0]![0].toString()).toBe('worker fixture')
  expect(JSON.parse(write.mock.calls[1]![0])).toEqual({
    scope,
    version: 1,
    image: 'sha256:' + 'b'.repeat(64),
    exec: true,
  })
  expect(JSON.parse(write.mock.calls[2]![0]).request.method).toBe('connect')
  await managed.close()
  expect(end).toHaveBeenCalledOnce()
})
test.each(['-L', 'host name', 'user@host:2222'])(
  'deny unsafe direct SDK host %#',
  async (target) => {
    await expect(connectSSH({ ...options, target })).rejects.toThrow('INVALID_SSH_TARGET')
    expect(spawn).not.toHaveBeenCalled()
  },
)
test.each([
  '',
  response(7, hello),
  'invalid\n',
  JSON.stringify({ seq: 1, error: 'secret' }) + '\n',
  response(1, {}),
])('reject EOF, corrupt data and mismatched replies %#', async (reply) => {
  const { end } = fake(reply)
  await expect(connectSSH({ scope, target: 'linux' })).rejects.toThrow('SSH_UNAVAILABLE')
  expect(end).toHaveBeenCalled()
})
test('connection loss is terminal without redispatch', async () => {
  const { handlers, write, kill } = fake(response(1, hello))
  const managed = await connectSSH(options)
  handlers.inerror!()
  handlers.error!()
  await expect(managed.body.inspect('k')).rejects.toThrow('SSH_UNAVAILABLE')
  expect(write).toHaveBeenCalledTimes(3)
  expect(kill).toHaveBeenCalled()
  await managed.close()
})
test('close deadline and request deadline are bounded', async () => {
  vi.useFakeTimers()
  const { child, kill, end } = fake(response(1, hello))
  child.stdout = (async function* () {
    yield Buffer.from(response(1, hello))
    await new Promise(() => {})
  })()
  end.mockImplementation(() => {})
  const m = await connectSSH(options)
  const pending = expect(m.body.inspect('k')).rejects.toThrow('SSH_UNAVAILABLE')
  await vi.advanceTimersByTimeAsync(80000)
  await pending
  const closing = m.close()
  await vi.advanceTimersByTimeAsync(12000)
  await closing
  expect(kill).toHaveBeenCalled()
})
