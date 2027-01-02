import { test, expect, vi } from 'vitest'
import { createWorker } from '@friday/body'
import { type BodyRequest, digest } from '@friday/protocol'
const scope = { tenant: 't', workspace: 'w', session: 's', principal: 'p' }
const token = 't'.repeat(40)
const auth = 'Bearer ' + token
const action = { name: 'fs.write', args: { path: 'src/a', content: 'new' } }
function setup(exec = false) {
  let resolve!: (str: string) => void
  const run = vi.fn(
    (_action: unknown, _signal: AbortSignal) =>
      new Promise<string>((r) => {
        resolve = r
      }),
  )
  const worker = createWorker({ scope, token, exec, box: { run, close: vi.fn() } })
  const rpc = (method: string, opts: Record<string, unknown> = {}, key = auth) =>
    worker(key, { version: 1, scope, method, ...opts })
  const { id } = rpc('connect') as { id: string }
  const operationId = digest('op')
  const executionId = operationId + '/1'
  const request: BodyRequest = {
    version: 1,
    bodyId: id,
    scope: { ...scope, run: 'r' },
    manifestDigest: digest('manifest'),
    operationId,
    executionId,
    attempt: 1,
    action,
  }
  const call = (method: string, data: unknown = executionId) => rpc(method, { id, data })
  const send = (overrides: object = {}) => call('execute', { ...request, ...overrides })
  return {
    rpc,
    call,
    run,
    id,
    executionId,
    send,
    finish: async () => {
      resolve('written')
      await Promise.resolve()
    },
  }
}
test('validate credentials and the full binding before serving', () => {
  const box = { run: vi.fn(), close: vi.fn() }
  for (const bad of ['short', ' '.repeat(33), 'a'.repeat(130)])
    expect(() => createWorker({ box, scope, token: bad })).toThrow('INVALID_BODY_TOKEN')
  expect(() => createWorker({ box, scope: { ...scope, tenant: '' }, token })).toThrow(
    'INVALID_SCOPE',
  )
})
test('authenticate and pin the workspace and instance before lookup', () => {
  const { rpc, id, call, run } = setup()
  expect(id).toMatch(/^docker@1:[a-f0-9-]{36}$/)
  expect(rpc('connect')).toEqual({
    id,
    tools: ['fs.read', 'fs.write', 'fs.edit', 'fs.apply_patch', 'fs.grep', 'fs.glob', 'fs.list'],
  })
  for (const key of ['', 'Bearer ' + 'b'.repeat(40)])
    expect(() => rpc('connect', {}, key)).toThrow('DENIED')
  for (const k of Object.keys(scope))
    expect(() => rpc('connect', { scope: { ...scope, [k]: 'foreign' } })).toThrow('DENIED')
  for (const opts of [{ version: 0 }, { id: 'replaced' }])
    expect(() => rpc('inspect', opts)).toThrow('DENIED')
  expect(() => call('other')).toThrow('INVALID_REQUEST')
  expect(() => call('inspect', [])).toThrow('INVALID_REQUEST')
  expect(() => call('cancel', 'x')).toThrow('INVALID_REQUEST')
  expect(run).not.toHaveBeenCalled()
})
test('duplicate delivery returns the same receipt and modified payloads fail', async () => {
  const { send, call, executionId, run, finish } = setup()
  expect(call('inspect')).toEqual({ executionId, status: 'unknown' })
  expect(send()).toEqual({ executionId, status: 'running' })
  expect(send()).toEqual(call('inspect'))
  expect(() => send({ action: { ...action, args: { ...action.args, path: 'b' } } })).toThrow(
    'CONFLICT',
  )
  const op = digest('second')
  expect(() => send({ operationId: op, executionId: op + '/1' })).toThrow('BUSY')
  await finish()
  const done = { executionId, status: 'completed', result: 'written' }
  expect(send()).toEqual(done)
  expect(call('cancel')).toEqual(done)
  expect(run).toHaveBeenCalledOnce()
  expect(send({ operationId: op, executionId: op + '/1' })).toMatchObject({ status: 'running' })
})
test('cancel fences late results and preemptively cancelled requests', async () => {
  const { send, call, run, finish } = setup()
  send()
  expect(call('cancel')).toMatchObject({ status: 'cancelled' })
  expect(run.mock.calls[0]![1].aborted).toBe(true)
  await finish()
  expect(send()).toMatchObject({ status: 'cancelled' })
  const first = setup()
  first.call('cancel')
  expect(first.send()).toMatchObject({ status: 'cancelled' })
  expect(first.run).not.toHaveBeenCalled()
})
test('never reopen an execution after an engine error', async () => {
  const { run, send } = setup()
  run.mockRejectedValueOnce(Error('private'))
  send()
  await Promise.resolve()
  expect(send()).toMatchObject({ status: 'failed' })
  expect(run).toHaveBeenCalledOnce()
})
test('remote execution is explicitly enabled and never implicit', () => {
  const shell = { name: 'sandbox.exec', args: { command: 'pwd' } }
  expect(() => setup().send({ action: shell })).toThrow('DENIED')
  const { send, id, rpc } = setup(true)
  expect(rpc('connect')).toEqual({
    id,
    tools: [
      'fs.read',
      'fs.write',
      'fs.edit',
      'fs.apply_patch',
      'fs.grep',
      'fs.glob',
      'fs.list',
      'sandbox.exec',
    ],
  })
  expect(send({ action: shell })).toMatchObject({ status: 'running' })
})
test.each([
  { version: 2 },
  { scope: { ...scope, run: 'x', workspace: 'other' } },
  { scope: { ...scope, run: '' } },
  { bodyId: 'stale' },
  { manifestDigest: '?' },
  { operationId: 0 },
  { operationId: 'x' },
  { executionId: 'wrong' },
  { attempt: 2 },
  { executionId: digest('op') + '/0', attempt: 0 },
  { attempt: 1.1 },
  { action: { name: 'unknown' } },
  { action: { ...action, args: { path: '../a', content: 'abc' } } },
])('reject invalid dispatch %# before execution', (overrides) => {
  const { send, run } = setup()
  expect(() => send(overrides)).toThrow()
  expect(run).not.toHaveBeenCalled()
})
test('the receipt table drops the oldest finished receipt and never a running one', async () => {
  const { call, send, finish } = setup()
  expect(send()).toMatchObject({ status: 'running' })
  for (let i = 0; i < 300; i++) call('cancel', digest(i) + '/1')
  expect(call('inspect')).toMatchObject({ status: 'running' })
  expect(call('inspect', digest(0) + '/1')).toMatchObject({ status: 'unknown' })
  expect(call('inspect', digest(299) + '/1')).toMatchObject({ status: 'cancelled' })
  await finish()
  expect(call('inspect')).toMatchObject({ status: 'completed' })
  const later = digest('later')
  expect(send({ operationId: later, executionId: later + '/1' })).toMatchObject({
    status: 'running',
  })
})
test('writes cannot be retried with a fresh attempt number, even before the first delivery', () => {
  const { send, executionId, run } = setup()
  expect(() => send({ attempt: 2, executionId: executionId.slice(0, -1) + '2' })).toThrow(
    'INVALID_REQUEST',
  )
  expect(run).not.toHaveBeenCalled()
})
test('reject coercible wire IDs, digests and unexpected action fields before execution', () => {
  const { send, run, executionId } = setup()
  for (const invalid of [
    { manifestDigest: [digest('m')] },
    { operationId: [executionId.split('/')[0]] },
    { action: { ...action, extra: true } },
    { action: { ...action, providerCallId: 42 } },
  ]) {
    expect(() => send(invalid)).toThrow('INVALID_REQUEST')
  }
  expect(run).not.toHaveBeenCalled()
})
