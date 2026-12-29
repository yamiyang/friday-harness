import { test, expect, vi, afterEach } from 'vitest'
import { createFriday } from '@friday/agent'
import { LocalBody } from '@friday/body'
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs'
const scope = { tenant: 'local', workspace: 'w', principal: 'user', session: 's', run: 'run' }
let root: string
function local() {
  root = mkdtempSync('.accept-')
  return new LocalBody({ root, scope })
}
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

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
test('a completed stream needs exact approval, a correlated receipt and one local write', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(stream(write))
    .mockResolvedValueOnce(stream([{ delta: { content: 'updated' }, finish_reason: 'stop' }]))
  const app = createFriday({ ...options, transport, scope, body: local() })
  const pending = await app.run('set VERSION to 2')
  const approval = pending.approval!
  const id = 'tool-' + pending.step
  expect(approval).toEqual({
    name: 'fs.write',
    providerCallId: 'call_s',
    args: { path: 'VERSION', content: '2' },
  })
  await expect(app.approve(id, { ...approval, providerCallId: 'wrong' })).rejects.toThrow()
  expect(app.body.calls).toHaveLength(0)
  const result = await app.approve(id, approval)
  expect(app.body.calls).toEqual([approval])
  expect(JSON.parse(String(transport.mock.calls[1]![1]!.body)).messages.at(-1)).toEqual({
    role: 'tool',
    tool_call_id: 'call_s',
    content: 'written',
  })
  expect(result.output).toBe('updated')
  expect(readFileSync(root + '/VERSION', 'utf8')).toBe('2')
  expect(app.replay()).toEqual(result)
  expect(transport).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(app.events())).not.toContain(options.apiKey)
})
test('an interrupted stream never reaches approval, a retry or LocalBody', async () => {
  const transport = vi.fn<typeof fetch>(async () => stream(write, false))
  const app = createFriday({ ...options, transport, scope, body: local() })
  expect(await app.run('set VERSION to 2')).toMatchObject({
    status: 'failed',
    approval: null,
    output: 'invalid_response',
  })
  expect(app.body.calls).toHaveLength(0)
  expect(transport).toHaveBeenCalledOnce()
})

import type { Body, BodyRequest } from '@friday/agent'
test('a JSON boundary drops a write reply, redelivers the request and recovers without a duplicate effect', async () => {
  const worker = local()
  const inodes: number[] = []
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  const requests: BodyRequest[] = []
  const body: Body = {
    id: worker.id,
    capabilities: (scope) => worker.capabilities(copy(scope)),
    async *execute(request, signal) {
      requests.push(copy(request))
      // Simulate duplicate delivery followed by a connection loss before the receipt.
      for (let i = 0; i < 2; i++)
        for await (const event of worker.execute(copy(request), signal)) {
          if (event.type === 'completed') {
            inodes.push(statSync(root + '/VERSION').ino)
            yield { type: 'progress', executionId: event.executionId, message: 'sent' }
          }
        }
    },
    cancel: (id) => worker.cancel(id),
    inspect: async (id) => copy(await worker.inspect(id)),
  }
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(stream(write))
    .mockResolvedValueOnce(stream([{ delta: { content: 'confirmed' }, finish_reason: 'stop' }]))
  const app = createFriday({
    ...options,
    scope,
    body,
    transport,
    prompt: { projectRules: 'private instructions' },
  })
  const waiting = await app.run('private question')
  expect(requests).toEqual([])
  const lost = await app.approve('tool-1', waiting.approval!)
  expect(lost.status).toBe('needs_reconciliation')
  expect(transport).toHaveBeenCalledOnce()
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests)).not.toMatch(/private|synthetic|gateway.example/)
  expect(inodes).toHaveLength(2)
  expect(inodes[0]).toEqual(inodes[1])
  const end = await app.reconcileBody()
  expect(end.output).toBe('confirmed')
  expect(end.history.map((h) => h.result)).toEqual(['written'])
  expect(app.replay()).toEqual(end)
  expect(readFileSync(root + '/VERSION', 'utf8')).toBe('2')
  expect(transport).toHaveBeenCalledTimes(2)
})
