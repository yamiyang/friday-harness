import { afterEach, expect, test, vi } from 'vitest'
import { connectRemote } from '@friday/body'
import { type BodyRequest, digest } from '@friday/protocol'
const id = 'docker@1:' + crypto.randomUUID()
const scope = { tenant: 'one', workspace: 'w', principal: 'p', session: 's', run: 'r' }
const input = { url: 'http://127.0.0.1:8787', scope, token: 'f'.repeat(32) }
const hello = { id, tools: ['fs.read', 'fs.write'] }
const executionId = digest('x') + '/1'
const req: BodyRequest = {
  version: 1,
  scope,
  bodyId: id,
  executionId,
  operationId: digest('x'),
  manifestDigest: digest('m'),
  attempt: 1,
  action: { name: 'fs.read', args: { path: 'a' } },
}
const completed = { executionId, status: 'completed', result: 'abc' }
const signal = new AbortController().signal
function mock(...responses: unknown[]) {
  const transport = vi.fn<typeof fetch>(async () => {
    const value = responses.shift()
    return value instanceof Response ? value : Response.json(value)
  })
  const connect = () => connectRemote({ ...input, transport })
  return { transport, connect }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
test.each([
  'http://example.org',
  'https://user:pw@host',
  'https://host/test',
  'https://host?q=a',
  'https://host#x',
  'ftp://host',
  'http://localhost:1',
])('reject unsafe endpoint %s before transport', async (url) => {
  const { transport } = mock()
  await expect(connectRemote({ ...input, url, transport })).rejects.toThrow('INVALID_BODY_URL')
  expect(transport).not.toHaveBeenCalled()
})
test('HTTPS client pins worker identity, rechecks visibility and transmits only the scoped protocol', async () => {
  const { transport } = mock(hello, hello, completed, completed, completed)
  vi.stubGlobal('fetch', transport)
  const body = await connectRemote({
    ...input,
    url: 'https://body.example',
    scope: { ...scope, private: 'never' } as typeof scope,
  })
  expect(body.id).toBe(id)
  expect(await body.capabilities(scope)).toEqual(hello.tools)
  expect(await collect(body.execute(req, signal))).toEqual([
    { executionId, type: 'completed', result: 'abc' },
  ])
  expect(await body.inspect(executionId)).toEqual(completed)
  await body.cancel(executionId)
  const sent = transport.mock.calls.map(([url, init]) => {
    expect(String(url)).toBe('https://body.example/v1/body')
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + input.token, 'content-type': 'application/json' },
    })
    expect(init!.signal).toBeInstanceOf(AbortSignal)
    expect(String(init!.body)).not.toMatch(/never|Bearer/)
    return JSON.parse(String(init!.body))
  })
  expect(sent.map((m) => m.method)).toEqual(['connect', 'connect', 'execute', 'inspect', 'cancel'])
  expect(sent[2]).toMatchObject({ id, version: 1, data: req })
})
test('polling completes a long operation without sending it again', async () => {
  vi.useFakeTimers()
  const { connect, transport } = mock(hello, { executionId, status: 'running' }, completed)
  const body = await connect()
  const it = body.execute(req, signal)[Symbol.asyncIterator]()
  expect((await it.next()).value).toMatchObject({ type: 'progress', executionId })
  const done = it.next()
  await vi.advanceTimersByTimeAsync(250)
  expect((await done).value).toMatchObject({ type: 'completed', result: 'abc' })
  expect(transport.mock.calls.map((c) => JSON.parse(String(c[1]!.body)).method)).toEqual([
    'connect',
    'execute',
    'inspect',
  ])
})
test('an unusable call is answered without being sent', async () => {
  const { connect, transport } = mock(hello)
  const body = await connect()
  const action = { name: 'fs.read', args: { path: '/etc/passwd' } }
  expect(await collect(body.execute({ ...req, action }, signal))).toEqual([
    {
      type: 'failed',
      executionId,
      retryable: false,
      outcome: 'not_applied',
      code: 'INVALID_ARGUMENTS',
    },
  ])
  expect(transport).toHaveBeenCalledOnce()
})
test('an abort stops polling', async () => {
  const { connect, transport } = mock(hello, { executionId, status: 'running' })
  const a = new AbortController()
  const it = (await connect()).execute(req, a.signal)[Symbol.asyncIterator]()
  await it.next()
  a.abort()
  await expect(it.next()).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(2)
})
test('unknown, failed and cancelled receipts never authorize retries', async () => {
  for (const status of ['cancelled', 'failed', 'unknown']) {
    const body = await mock(hello, { executionId, status }).connect()
    expect(await collect(body.execute(req, signal))).toEqual([
      { type: 'failed', executionId, retryable: false },
    ])
  }
})
test('no foreign calls, stale adapters or aborted dispatch', async () => {
  const { connect, transport } = mock(hello, { ...hello, id: 'docker@1:' + crypto.randomUUID() })
  const body = await connect()
  const other = { ...scope, tenant: 'two' }
  await expect(body.capabilities(other)).rejects.toThrow('DENIED')
  for (const data of [
    { ...req, scope: other },
    { ...req, bodyId: 'stale' },
  ])
    await expect(collect(body.execute(data, signal))).rejects.toThrow('DENIED')
  await expect(collect(body.execute(req, AbortSignal.abort()))).rejects.toThrow()
  expect(transport).toHaveBeenCalledOnce()
  await expect(body.capabilities(scope)).rejects.toThrow('BODY_REPLACED')
})
test.each([
  {},
  { ...hello, tools: null },
  { ...hello, tools: ['env.read'] },
  new Response('private', { status: 403 }),
  new Response(null),
  new Response('x'.repeat(300000)),
  new Response('private'),
])('redact malformed discovery response %#', async (answer) => {
  await expect(mock(answer).connect()).rejects.toThrow('REMOTE_UNAVAILABLE')
})
test.each([
  { ...completed, executionId: 'other' },
  { executionId, status: 'invalid' },
  { ...completed, result: 1 },
])('reject malformed receipt %#', async (answer) => {
  const body = await mock(hello, answer).connect()
  await expect(body.inspect(executionId)).rejects.toThrow('INVALID_RECEIPT')
})

async function collect<T>(input: AsyncIterable<T>) {
  const values: T[] = []
  for await (const v of input) values.push(v)
  return values
}
