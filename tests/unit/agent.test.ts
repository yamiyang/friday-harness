import { mockTools } from '@friday/memory'
import { expect, test, vi } from 'vitest'
import { createFriday } from '@friday/agent'
import type { ModelEvent } from '@friday/protocol'

const options = {
  baseURL: 'https://example.test/gateway/v1',
  apiKey: 'private-test-key',
  model: 'model-A',
}
function ask(name: string, args: object) {
  return {
    finish_reason: 'tool_calls',
    message: {
      content: null,
      tool_calls: [
        { type: 'function', id: 'external-1', function: { name, arguments: JSON.stringify(args) } },
      ],
    },
  }
}
const text = { finish_reason: 'stop', message: { content: 'result' } }
function mock(...choices: object[]) {
  return vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [choices.shift()],
      usage: { prompt_tokens: 6, completion_tokens: 2 },
    }),
  )
}
test('configured SDK drives a real request contract against mock files', async () => {
  const events: ModelEvent[] = []
  const transport = mock(ask('fs_read', { path: 'VERSION' }), text)
  const app = createFriday({
    ...options,
    transport,
    grants: ['fs.read'],
    files: { VERSION: '1.2' },
    onEvent: (e) => events.push(e),
  })
  const seq: number[] = []
  app.subscribe((e) => seq.push(e.seq))
  const result = await app.run('Read VERSION')
  expect(result).toMatchObject({
    output: 'result',
    used: 4,
    status: 'completed',
    manifest: { versions: { model: 'model-A' } },
  })
  expect(seq).toHaveLength(7)
  expect(transport).toHaveBeenCalledTimes(2)
  const second = JSON.parse(String(transport.mock.calls[1]?.[1]?.body))
  expect(second.messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'external-1',
    content: '1.2',
  })
  expect(events.filter((e) => e.type === 'usage')).toHaveLength(2)
  expect(app.hands.revision).toBe(0)
  expect(app.replay()).toEqual(result)
  expect(JSON.stringify([app, app.events(), result])).not.toContain(options.apiKey)
  await expect(app.run('second')).rejects.toThrow('ALREADY_STARTED')
})
test('exact approval, then one virtual write', async () => {
  const transport = mock(ask('fs_write', { path: 'a', content: 'hello' }), text)
  const app = createFriday({ ...options, transport, grants: ['fs.write'] })
  const wait = await app.run('write a')
  expect(wait.approval?.name).toBe('fs.write')
  expect(app.hands.revision).toBe(0)
  const done = await app.approve('tool-1', wait.approval!)
  expect(done.output).toBe('result')
  expect(app.hands.revision).toBe(1)
})
test('revoking the grant after the model request blocks the write', async () => {
  const app = createFriday({
    ...options,
    transport: mock(ask('fs_write', { path: 'x', content: 'x' })),
    grants: ['fs.write'],
  })
  const waiting = await app.run('write')
  app.revoke('fs.write')
  expect((await app.approve('tool-1', waiting.approval!)).output).toBe('revoked')
  expect(app.hands.calls).toHaveLength(0)
})
test('retry limits, credential isolation and denial by default', async () => {
  // Bound the fixture even if a mutant removes the retry guard.
  const transport = vi
    .fn<typeof fetch>(async () => new Response(null, { status: 400 }))
    .mockResolvedValueOnce(new Response('secret', { status: 429 }))
    .mockResolvedValueOnce(new Response('secret', { status: 429 }))
  const app = createFriday({ ...options, transport, limits: { retries: 1 } })
  expect((await app.run('x')).output).toBe('http_429')
  expect(transport).toHaveBeenCalledTimes(2)
  expect(JSON.parse(String(transport.mock.calls[0]![1]?.body))).not.toHaveProperty('tools')
  expect(JSON.stringify(app.events())).not.toContain('secret')
})
test('aborts the HTTP operation on cancel', async () => {
  let aborted = false
  const app = createFriday({
    ...options,
    transport: (_, init) =>
      new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => {
          aborted = true
          reject(Error('cancelled'))
        })
      }),
  })
  const pending = app.run('wait')
  app.cancel()
  expect((await pending).status).toBe('cancelled')
  expect(aborted).toBe(true)
})
test('shared virtual tool policies cannot be changed between runs', () => {
  expect(Object.isFrozen(mockTools)).toBe(true)
  for (const tool of mockTools) {
    expect(Object.isFrozen(tool)).toBe(true)
    expect(Object.isFrozen(tool.fields)).toBe(true)
  }
})
test('a busy approval cannot silently change state from a subscriber', async () => {
  const app = createFriday({
    ...options,
    grants: ['fs.write'],
    transport: mock(ask('fs_write', { path: 'x', content: 'x' }), text),
  })
  let nested: Promise<unknown> | undefined
  app.subscribe(({ fact }) => {
    if (fact.name === 'approval_requested') nested = app.approve('tool-1', app.replay().approval!)
  })
  const state = await app.run('write')
  await expect(nested).rejects.toThrow('BUSY')
  expect(state.approval?.name).toBe('fs.write')
  expect(app.hands.calls).toHaveLength(0)
})
