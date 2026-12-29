import { expect, test } from 'vitest'
import { MockBody } from '@friday/testkit'
import type { BodyRequest, BodyEvent } from '@friday/protocol'
const scope = { tenant: 't', workspace: 'w', principal: 'p', session: 's', run: 'r' }
const write: BodyRequest = {
  version: 1,
  scope,
  bodyId: 'mock@1',
  manifestDigest: 'manifest',
  operationId: 'op',
  executionId: 'x',
  attempt: 1,
  action: { name: 'fs.write', args: { path: 'a', content: 'value' } },
}
async function collect(body: MockBody, request = write, signal = new AbortController().signal) {
  const events: BodyEvent[] = []
  for await (const e of body.execute(request, signal)) events.push(e)
  return events
}
test('a mock body advertises virtual tools, dispatches once and returns a copied receipt', async () => {
  const body = new MockBody()
  expect(await body.capabilities(scope)).toEqual(['fs.write', 'fs.read', 'env.read', 'test.run'])
  expect(await body.inspect('x')).toEqual({ executionId: 'x', status: 'unknown' })
  const event = { type: 'completed', executionId: 'x', result: 'written:1' }
  expect(await collect(body)).toEqual([event])
  expect(await collect(body)).toEqual([event])
  const receipt = await body.inspect('x')
  expect(receipt).toEqual({ executionId: 'x', status: 'completed', result: 'written:1' })
  receipt.status = 'unknown'
  await body.cancel('x')
  expect((await body.inspect('x')).status).toBe('completed')
  expect(body.revision).toBe(1)
  expect(body.calls).toHaveLength(1)
  expect(
    await collect(body, {
      ...write,
      operationId: 'read',
      executionId: 'y',
      action: { name: 'fs.read', args: { path: 'a' } },
    }),
  ).toMatchObject([{ result: 'value' }])
})
test('execution id reuse with changed arguments or a foreign scope is rejected', async () => {
  const body = new MockBody()
  await collect(body)
  for (const patch of [
    { scope: { ...scope, tenant: 'other' } },
    { action: { name: 'fs.write', args: { path: 'a', content: 'edit' } } },
  ]) {
    await expect(collect(body, { ...write, ...patch })).rejects.toThrow('BODY_CONFLICT')
  }
  expect(body.revision).toBe(1)
})
test('cancel before dispatch and an aborted signal cannot mutate virtual data', async () => {
  const b = new MockBody()
  await b.cancel('x')
  expect((await b.inspect('x')).status).toBe('cancelled')
  expect(await collect(b)).toEqual([{ executionId: 'x', type: 'failed', retryable: false }])
  const abort = new AbortController()
  abort.abort()
  expect(await collect(b, { ...write, executionId: 'y' }, abort.signal)).toMatchObject([
    { type: 'failed' },
  ])
  expect(b.calls).toEqual([])
})
test('virtual data is bound to one tenant, principal, workspace and session across runs', async () => {
  const body = new MockBody()
  await body.capabilities(scope)
  await collect(body)
  await body.capabilities({ ...scope, run: 'next' })
  for (const key of ['tenant', 'workspace', 'principal', 'session']) {
    const foreign = { ...scope, [key]: 'other' }
    await expect(body.capabilities(foreign)).rejects.toThrow('BODY_SCOPE')
    await expect(collect(body, { ...write, executionId: 'fresh', scope: foreign })).rejects.toThrow(
      'BODY_SCOPE',
    )
  }
  await expect(collect(body, { ...write, bodyId: 'other' })).rejects.toThrow('BODY_PROTOCOL')
  await expect(collect(body, { ...write, version: 2 } as never)).rejects.toThrow('BODY_PROTOCOL')
})
