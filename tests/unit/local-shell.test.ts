import { test, vi, expect, afterEach } from 'vitest'
import { LocalBody } from '@friday/body'
import { EventEmitter } from 'node:events'
import { digest, type BodyRequest } from '@friday/protocol'
const os = vi.hoisted(() => ({ spawn: vi.fn(), kill: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: os.spawn }))
const disk = vi.hoisted(() => ({ write: vi.fn(), open: vi.fn(), remove: vi.fn() }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    writeSync: (_fd: number, data: Buffer, at: number) => disk.write(at) ?? data.length - at,
    openSync: (...args: Parameters<typeof fs.openSync>) => disk.open() ?? fs.openSync(...args),
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      disk.remove(String(args[0]))
      fs.rmSync(...args)
    },
  }
})
vi.mock('node:process', () => ({ kill: os.kill }))
const scope = { tenant: 'local', principal: 'u', session: 's', workspace: 'project', run: 'r' }
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})
let seq = 0
function fixture(
  pid: number | undefined,
  command = 'echo hello',
  body = new LocalBody({ scope, exec: true }),
) {
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  })
  os.spawn.mockReturnValue(child)
  const operationId = digest(++seq),
    executionId = operationId + '/1'
  const req: BodyRequest = {
    version: 1,
    scope,
    bodyId: body.id,
    operationId,
    executionId,
    attempt: 1,
    manifestDigest: digest('v'),
    action: { name: 'sandbox.exec', args: { command } },
  }
  const ctl = new AbortController()
  const done = (async () => {
    for await (const e of body.execute(req, ctl.signal)) return e
  })()
  return { body, child, ctl, done, executionId }
}
test('host command gets only the fixed PATH and combined bounded output', async () => {
  const { child, done } = fixture(123)
  child.stdout.emit('data', Buffer.from('a'))
  child.stderr.emit('data', Buffer.from('b'))
  child.emit('close', 0)
  expect(await done).toMatchObject({ type: 'completed', result: 'ab\nexit=0' })
  expect(os.spawn).toHaveBeenCalledWith(
    '/bin/sh',
    ['-c', 'echo hello'],
    expect.objectContaining({
      detached: true,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  )
})
test.each(['cancel', 'abort', 'closed', 'gone'])(
  'terminate the group on %s and ignore late output',
  async (why) => {
    vi.useFakeTimers()
    const { child, ctl, body, done, executionId } = fixture(123)
    if (why === 'cancel') await body.cancel(executionId)
    if (why === 'abort') ctl.abort()
    if (why === 'gone')
      os.kill.mockImplementation(() => {
        throw Error('gone')
      })
    if (why === 'closed' || why === 'gone') await body.close()
    child.emit('close', null)
    expect((await done)?.type).toBe('failed')
    expect(os.kill).toHaveBeenCalledWith(-123, 'SIGKILL')
    expect(vi.getTimerCount()).toBe(0)
  },
)
test('a command may take ten minutes, then its output so far and the reason become the result', async () => {
  vi.useFakeTimers()
  const { child, done, body } = fixture(123)
  child.stdout.emit('data', Buffer.from('step 1'))
  vi.advanceTimersByTime(599999)
  expect(os.kill).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(os.kill).toHaveBeenCalledWith(-123, 'SIGKILL')
  child.stdout.emit('data', Buffer.from('late'))
  child.emit('close', null)
  const event = await done
  expect(event).toMatchObject({
    type: 'completed',
    result: expect.stringMatching(/^step 1\n\[Stopped: .*longer than 10 minutes\..*\]\nexit=124$/),
  })
  expect(vi.getTimerCount()).toBe(0)
  await body.close()
})
test('output has no limit short of one that protects the disk', async () => {
  const { child, done, body } = fixture(123)
  const chunk = Buffer.alloc(2 ** 26, 'x')
  for (let i = 0; i < 16; i++) child.stdout.emit('data', chunk)
  expect(os.kill).not.toHaveBeenCalled()
  child.stderr.emit('data', Buffer.from('!'))
  expect(os.kill).toHaveBeenCalledWith(-123, 'SIGKILL')
  expect(await done).toMatchObject({
    type: 'completed',
    result: expect.stringMatching(/more than 1 GB of output.*\nexit=124$/s),
  })
  await body.close()
})
test('a failed launch does not expose host details', async () => {
  const { child, done } = fixture(undefined)
  child.emit('error', Error('private'))
  const event = await done
  expect(event?.type).toBe('failed')
  expect(JSON.stringify(event)).not.toContain('private')
  expect(os.kill).not.toHaveBeenCalled()
})
test('output drained after the shell exits is kept, then the pipes are released', async () => {
  vi.useFakeTimers()
  const { child, done, body } = fixture(123)
  Object.assign(child.stdout, { destroy: vi.fn() })
  Object.assign(child.stderr, { destroy: vi.fn() })
  child.emit('exit', 0)
  vi.advanceTimersByTime(1500)
  child.stdout.emit('data', Buffer.from('more'))
  vi.advanceTimersByTime(1500)
  child.stdout.emit('data', Buffer.from(' text'))
  vi.advanceTimersByTime(2000)
  expect(await done).toMatchObject({
    result: expect.stringMatching(/^more text\n\[A background .*\]\nexit=0$/),
  })
  expect(os.kill).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  await body.close()
})

test('status runs with a fixed script and positional arguments, without hooks or optional locks', async () => {
  const { child, done } = fixture(123, 'git status -sb')
  child.emit('close', 0)
  await done
  const [program, argv] = os.spawn.mock.calls[0]!
  expect(program).toBe('/bin/sh')
  expect(argv).toEqual(['-c', expect.stringContaining('--no-optional-locks'), 'friday', '-sb'])
  expect(argv[1]).toContain('core.fsmonitor=false')
  expect(argv[1]).toContain('core.hooksPath=/dev/null')
  expect(argv[1]).toContain('--ignore-submodules=all')
})

const large = Buffer.alloc(30000, 'x')
const text = (event: object | undefined) => (event as { result: string }).result
test('a disk that cannot store the output does not fail the command', async () => {
  const fail = () => {
    throw Error('ENOSPC')
  }
  for (const broken of [disk.open, disk.write]) {
    const { child, done, body } = fixture(123)
    broken.mockImplementationOnce(fail)
    child.stdout.emit('data', large)
    child.stdout.emit('data', large)
    child.emit('close', 0)
    expect(text(await done)).toMatch(
      /\[35424 bytes omitted\. Ask for a smaller part.*\]\nx+\nexit=0$/,
    )
    await body.close()
  }
})
test('partial writes continue where they stopped', async () => {
  const { child, done, body } = fixture(123)
  disk.write.mockReturnValueOnce(10000)
  child.stdout.emit('data', large)
  child.emit('close', 0)
  expect(text(await done)).toContain('Full output: ')
  expect(disk.write.mock.calls).toEqual([[0], [10000]])
  await body.close()
})
test('the oldest outputs go first once all of them pass the limit', async () => {
  const chunk = Buffer.alloc(2 ** 26, 'x')
  const paths: string[] = []
  let body: LocalBody | undefined
  for (let run = 0; run < 3; run++) {
    const next = fixture(123, 'make', body)
    body = next.body
    for (let i = 0; i < 9; i++) next.child.stdout.emit('data', chunk)
    next.child.emit('close', 0)
    paths.push(/Full output: (\S+)/.exec(text(await next.done))![1]!)
  }
  expect(disk.remove.mock.calls.map((c) => c[0])).toEqual(paths.slice(0, 2))
  await body!.close()
})
