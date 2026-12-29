import { test, expect, vi } from 'vitest'
import { createFriday } from '@friday/agent'

const options = {
  baseURL: 'https://gateway.example/v1',
  model: 'chat',
  apiKey: 'synthetic',
  stream: true,
  grants: ['fs.write'],
  limits: { retries: 2 },
}
function stream(parts: object[], done = true) {
  const body = parts
    .map((choice) => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n')
    .join('')
  return new Response(body + (done ? 'data: [DONE]\n\n' : ''), {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}
const write = [
  {
    delta: {
      tool_calls: [
        {
          index: 0,
          id: 'call_s',
          type: 'function',
          function: { name: 'fs_write', arguments: '{"path":"VERSION",' },
        },
      ],
    },
    finish_reason: null,
  },
  {
    delta: { tool_calls: [{ index: 0, function: { arguments: '"content":"2"}' } }] },
    finish_reason: 'tool_calls',
  },
]
test('a completed stream needs exact approval, a correlated receipt and one mock write', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(stream(write))
    .mockResolvedValueOnce(stream([{ delta: { content: 'updated' }, finish_reason: 'stop' }]))
  const app = createFriday({ ...options, transport })
  const pending = await app.run('set VERSION to 2')
  const approval = pending.approval!
  const id = 'tool-' + pending.step
  expect(approval).toEqual({
    name: 'fs.write',
    providerCallId: 'call_s',
    args: { path: 'VERSION', content: '2' },
  })
  await expect(app.approve(id, { ...approval, providerCallId: 'wrong' })).rejects.toThrow()
  expect(app.hands.calls).toHaveLength(0)
  const result = await app.approve(id, approval)
  expect(app.hands.calls).toEqual([approval])
  expect(JSON.parse(String(transport.mock.calls[1]![1]!.body)).messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'call_s',
    content: 'written:1',
  })
  expect(result.output).toBe('updated')
  expect(app.replay()).toEqual(result)
  expect(transport).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(app.events())).not.toContain(options.apiKey)
})
test('an interrupted stream never reaches approval, a retry or Mock Hands', async () => {
  const transport = vi.fn<typeof fetch>(async () => stream(write, false))
  const app = createFriday({ ...options, transport })
  expect(await app.run('set VERSION to 2')).toMatchObject({
    status: 'failed',
    approval: null,
    output: 'invalid_response',
  })
  expect(app.hands.calls).toHaveLength(0)
  expect(transport).toHaveBeenCalledOnce()
})
