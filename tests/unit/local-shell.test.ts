import { test, vi, expect, afterEach } from 'vitest'
import { LocalBody } from '@friday/body'
import { EventEmitter } from 'node:events'
import { digest, type BodyRequest } from '@friday/protocol'
const os = vi.hoisted(() => ({ spawn: vi.fn(), kill: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: os.spawn }))
vi.mock('node:process', () => ({ kill: os.kill }))
const scope = { tenant: 'local', principal: 'u', session: 's', workspace: 'project', run: 'r' }
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})
function fixture(pid: number | undefined, command = 'echo hello') {
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  })
  os.spawn.mockReturnValue(child)
  const body = new LocalBody({ scope, exec: true })
  const operationId = digest('one'),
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
test.each(['cancel', 'abort', 'timeout', 'overflow', 'closed', 'gone'])(
  'terminate the group on %s and ignore late output',
  async (why) => {
    vi.useFakeTimers()
    const { child, ctl, body, done, executionId } = fixture(123)
    if (why === 'cancel') await body.cancel(executionId)
    if (why === 'abort') ctl.abort()
    if (why === 'timeout') vi.advanceTimersByTime(30000)
    if (why === 'overflow') child.stdout.emit('data', Buffer.alloc(24577))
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
test('failed launch and signal exits do not expose host details', async () => {
  const a = fixture(undefined)
  a.child.emit('error', Error('private'))
  expect((await a.done)?.type).toBe('failed')
  expect(os.kill).not.toHaveBeenCalled()
  const b = fixture(123)
  b.child.emit('close', null)
  expect((await b.done)?.type).toBe('failed')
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
