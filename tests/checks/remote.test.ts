import { test, expect, vi } from 'vitest'
import { createWorker, connectRemote } from '@friday/body'
import { createFriday } from '@friday/agent'

test('a lost Docker reply is reconciled against the original worker after duplicate delivery', async () => {
  const scope = { tenant: 'a', session: 's', workspace: 'w', principal: 'p', run: 'r' }
  const token = crypto.randomUUID()
  const run = vi.fn(async () => 'written')
  const dispatch = createWorker({ scope, token, box: { run, close: vi.fn() } })
  const transport: typeof fetch = async (_url, options) => {
    const message = JSON.parse(String(options!.body))
    const invoke = () => dispatch(new Headers(options!.headers).get('authorization')!, message)
    const reply = invoke()
    if (message.method === 'execute') {
      expect(invoke()).toEqual(reply)
      throw Error('gateway disconnected')
    }
    return Response.json(reply)
  }
  const body = await connectRemote({ url: 'https://example.test', token, scope, transport })
  const model = vi.fn<typeof fetch>(async (_url, init) => {
    const messages = JSON.parse(String(init!.body)).messages
    const first = messages.length === 1
    return Response.json({
      choices: [
        first
          ? {
              finish_reason: 'tool_calls',
              message: {
                tool_calls: [
                  {
                    type: 'function',
                    id: 'tool1',
                    function: {
                      name: 'fs_write',
                      arguments: JSON.stringify({ path: 'note', content: 'a' }),
                    },
                  },
                ],
              },
            }
          : { finish_reason: 'stop', message: { content: messages.at(-1).content } },
      ],
      usage: { prompt_tokens: 8, completion_tokens: 3 },
    })
  })
  const agent = createFriday({
    scope,
    body,
    baseURL: 'https://mock.invalid',
    model: 'mock',
    apiKey: 'synthetic',
    stream: false,
    transport: model,
    grants: ['fs.write'],
  })
  const state = await agent.run('save note')
  expect(run).not.toHaveBeenCalled()
  const lost = await agent.approve('tool-1', state.approval!)
  expect(lost.status).toBe('needs_reconciliation')
  expect(model).toHaveBeenCalledOnce()
  const end = await agent.reconcileBody()
  expect(end.output).toBe('written')
  expect(agent.replay()).toEqual(end)
  expect(run).toHaveBeenCalledOnce()
  expect(JSON.stringify(agent.events())).not.toContain(token)
})
