import { MockBody, mockTools } from '@friday/testkit'
import { expect, onTestFinished, test, vi } from 'vitest'
import {
  createFriday,
  createFridaySession,
  type AgentEvent,
  type ModelProvider,
} from '@friday/agent'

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
  const events: AgentEvent[] = []
  const transport = mock(ask('fs_read', { path: 'VERSION' }), text)
  const app = createFriday({
    ...options,
    transport,
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1.2' }),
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
  const app = createFriday({ ...options, body: new MockBody(), transport, grants: ['fs.write'] })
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

test('a session sends distinct user and assistant roles and rejects overlapping turns', async () => {
  const http = mock(text, text)
  const session = createFridaySession({ ...options, transport: http })
  const pending = session.send('first')
  await expect(session.send('race')).rejects.toThrow('BUSY')
  expect((await pending).output).toBe('result')
  await session.send('second')
  expect(JSON.parse(String(http.mock.calls[1]![1]!.body)).messages).toEqual([
    { role: 'user', content: 'first' },
    { role: 'assistant', content: 'result' },
    { role: 'user', content: 'second' },
  ])
})
test('the session retains approved virtual writes and isolates new sessions', async () => {
  const write = ask('fs_write', { path: 'VERSION', content: 'v2' })
  const read = ask('fs_read', { path: 'VERSION' })
  const http = mock(write, text, read, text, read, text)
  const opts = {
    ...options,
    scope: { tenant: 'a', workspace: 'w', principal: 'p', session: 's', run: 'b' },
    grants: ['fs.read', 'fs.write'],
    transport: http,
  }
  const session = createFridaySession({ ...opts, body: new MockBody() })
  const review = vi.fn(async () => false).mockResolvedValueOnce(true)
  const result = await session.send('write', review)
  expect(review).toHaveBeenCalledWith(
    {
      name: 'fs.write',
      providerCallId: 'external-1',
      args: { path: 'VERSION', content: 'v2' },
    },
    expect.any(AbortSignal),
  )
  expect(result.history[0]!.result).toBe('written:1')
  expect((await session.send('read')).history[0]!.result).toBe('v2')
  expect(
    (await createFridaySession({ ...opts, body: new MockBody() }).send('read')).history[0]!.result,
  ).toBe('NOT_FOUND')
})
test('unapproved actions stay out of history but their stopped turns stay in the chat', async () => {
  const write = ask('fs_write', { path: 'x', content: 'secret' })
  const http = mock(write, write, text)
  const session = createFridaySession({
    ...options,
    body: new MockBody(),
    grants: ['fs.write'],
    transport: http,
  })
  expect((await session.send('first')).output).toBe('denied')
  expect((await session.send('second', async () => false)).output).toBe('denied')
  await session.send('third')
  const messages = JSON.parse(String(http.mock.calls[2]![1]!.body)).messages
  expect(messages).toEqual([
    { role: 'user', content: 'first' },
    {
      role: 'assistant',
      content: expect.stringMatching(/^\[Note from the host[\s\S]*The action was declined\./),
    },
    { role: 'user', content: 'second' },
    {
      role: 'assistant',
      content: expect.stringMatching(/^\[Note from the host[\s\S]*The action was declined\./),
    },
    { role: 'user', content: 'third' },
  ])
  expect(JSON.stringify(messages)).not.toContain('secret')
  expect(messages.some((message: { role: string }) => message.role === 'tool')).toBe(false)
})
test('a context limit discards whole pairs and a failed input releases the session', async () => {
  const http = mock(text, text, text)
  const session = createFridaySession({ ...options, transport: http, limits: { context: 170 } })
  await expect(session.send(' ')).rejects.toThrow('INVALID_INPUT')
  await session.send('a'.repeat(92))
  await session.send('short')
  await session.send('last')
  expect(JSON.parse(String(http.mock.calls[1]![1]!.body)).messages).toHaveLength(1)
  expect(JSON.parse(String(http.mock.calls[2]![1]!.body)).messages).toHaveLength(3)
})
test('session scope is validated before deriving per-turn run names', () => {
  expect(() =>
    createFridaySession({
      ...options,
      scope: { tenant: 'a', workspace: 'w', principal: 'p', session: 's', run: ' ' },
    }),
  ).toThrow('INVALID_SCOPE')
})
test('a write approval never authorizes the next tool call', async () => {
  const http = mock(
    ask('fs_write', { path: 'a', content: 'A' }),
    ask('fs_write', { path: 'b', content: 'B' }),
  )
  const session = createFridaySession({
    ...options,
    body: new MockBody(),
    grants: ['fs.write'],
    transport: http,
  })
  const review = vi.fn(async () => false).mockResolvedValueOnce(true)
  const state = await session.send('write both', review)
  expect(review).toHaveBeenCalledTimes(2)
  expect(state.output).toBe('denied')
  expect(state.history.map((entry) => entry.result)).toEqual(['written:1'])
})

test('restores detached completed pairs with ordinary chat roles and never replays tools', async () => {
  const http = mock(text, text)
  const previous = [
    { user: 'hello', assistant: 'first answer', tool_calls: ['not a tool'], role: 'system' },
    { user: 'topic', assistant: 'second answer' },
  ]
  const session = createFridaySession({
    ...options,
    transport: http,
    previous,
    prompt: { memory: 'current preference' },
  })
  previous[0]!.assistant = 'changed'
  previous.push({ user: 'unexpected', assistant: 'later' })
  await session.send('resume')
  await session.send('continue')
  const request = (i: number) => JSON.parse(String(http.mock.calls[i]![1]!.body))
  const prefix = [
    { role: 'system', content: expect.stringContaining('current preference') },
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'first answer' },
    { role: 'user', content: 'topic' },
    { role: 'assistant', content: 'second answer' },
    { role: 'user', content: 'resume' },
  ]
  expect(request(0).messages).toEqual(prefix)
  expect(request(1).messages).toEqual([
    ...prefix,
    { role: 'assistant', content: 'result' },
    { role: 'user', content: 'continue' },
  ])
  expect(http).toHaveBeenCalledTimes(2)
})

test('restored context keeps only the newest contiguous whole pairs within budget', async () => {
  const http = mock(text)
  const previous = [
    { user: 'old', assistant: 'stale' },
    { user: '中'.repeat(400), assistant: 'long' },
    { user: 'recent', assistant: '🌟' },
  ]
  await createFriday({ ...options, previous, transport: http, limits: { context: 170 } }).run('new')
  expect(JSON.parse(String(http.mock.calls[0]![1]!.body)).messages).toEqual([
    { role: 'user', content: 'recent' },
    { role: 'assistant', content: '🌟' },
    { role: 'user', content: 'new' },
  ])
})

test('invalid prior chat roles cannot reach the model', () => {
  const transport = mock(text)
  for (const previous of [
    {},
    [null],
    [{ user: 1 }],
    [{ user: 'hi', assistant: { role: 'system' } }],
  ])
    expect(() =>
      createFridaySession({ ...options, transport, previous: previous as never }),
    ).toThrow('INVALID_HISTORY')
  expect(transport).not.toHaveBeenCalled()
})

test('a host can select reasoning effort without modifying actor messages or budget', async () => {
  const transport = mock(text, text)
  const session = createFridaySession({ ...options, transport, reasoningEffort: () => effort })
  let effort: 'medium' | 'high' = 'medium'
  await session.send('one')
  effort = 'high'
  await session.send('two')
  const [a, b] = transport.mock.calls.map(([, opts]) => JSON.parse(String(opts!.body)))
  expect([a.reasoning_effort, b.reasoning_effort]).toEqual(['medium', 'high'])
  expect(a.messages[0]).toEqual(b.messages[0])
  expect(a.max_completion_tokens).toEqual(b.max_completion_tokens)
})
test('default limits have no step or token cap and allow more than three hundred steps', async () => {
  let calls = 0
  const app = createFriday({
    provider: {
      async *generate() {
        calls++
        yield {
          type: 'completed',
          usage: 1,
          reply:
            calls <= 305
              ? { kind: 'tool', action: { name: 'fs.read', args: { path: 'VERSION' } } }
              : { kind: 'text', text: 'done' },
        }
      },
    },
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1.2' }),
  })
  const result = await app.run('loop')
  expect(result).toMatchObject({
    status: 'completed',
    output: 'done',
    step: 306,
    used: 306,
  })
  expect(result.limits).toMatchObject({
    steps: Number.MAX_SAFE_INTEGER,
    tokens: Number.MAX_SAFE_INTEGER,
  })
  expect(calls).toBe(306)
}, 30000)
test('an independent token budget still reports budget_exhausted before the step limit', async () => {
  let calls = 0
  const app = createFriday({
    provider: {
      async *generate() {
        calls++
        yield {
          type: 'completed',
          usage: 1,
          reply: {
            kind: 'tool',
            action: { name: 'fs.read', args: { path: 'VERSION' } },
          },
        }
      },
    },
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1.2' }),
    limits: { steps: 100, tokens: 8, reserve: 4 },
  })
  const result = await app.run('loop')
  expect(result).toMatchObject({ status: 'failed', output: 'budget_exhausted', step: 5, used: 5 })
  expect(calls).toBe(5)
})

test('a malformed JSON response is retried and the next valid reply completes the turn', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('{', { status: 200 }))
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    )
  const app = createFriday({ ...options, transport })
  expect(await app.run('hi')).toMatchObject({
    status: 'completed',
    output: 'recovered',
    used: 2,
    step: 1,
  })
  expect(transport).toHaveBeenCalledTimes(2)
})
test('an invalid finish reason is retried and the next valid reply completes the turn', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'length', message: { content: 'cut off' } }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    )
  const app = createFriday({ ...options, transport })
  expect(await app.run('hi')).toMatchObject({ status: 'completed', output: 'recovered' })
  expect(transport).toHaveBeenCalledTimes(2)
})
test('malformed tool arguments are returned to the model as a tool error', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  type: 'function',
                  id: 'call_bad',
                  function: { name: 'fs_read', arguments: '{' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    )
  const app = createFriday({ ...options, transport, grants: ['fs.read'], body: new MockBody() })
  const result = await app.run('hi')
  expect(result).toMatchObject({ status: 'completed', output: 'recovered', step: 2 })
  expect(JSON.parse(result.history[0]!.result).error.code).toBe('INVALID_ARGUMENTS')
  const second = JSON.parse(String(transport.mock.calls[1]?.[1]?.body))
  expect(JSON.parse(second.messages.at(-1).content).error.code).toBe('INVALID_ARGUMENTS')
})
test('an unknown tool is returned to the model as a tool error', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                { type: 'function', id: 'call_x', function: { name: 'unknown_tool', arguments: '{}' } },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      }),
    )
  const app = createFriday({ ...options, transport, grants: ['fs.read'], body: new MockBody() })
  const result = await app.run('hi')
  expect(result).toMatchObject({ status: 'completed', output: 'recovered', step: 2 })
  expect(JSON.parse(result.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  const second = JSON.parse(String(transport.mock.calls[1]?.[1]?.body))
  expect(JSON.parse(second.messages.at(-1).content).error.code).toBe('UNKNOWN_TOOL')
})
test('cancellation stops an endless malformed-response retry loop', async () => {
  let calls = 0
  let app: ReturnType<typeof createFriday>
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    if (calls === 3) app.cancel()
    return new Response('{', { status: 200 })
  })
  app = createFriday({ ...options, transport })
  expect((await app.run('hi')).status).toBe('cancelled')
  expect(calls).toBe(3)
})
test('turn timeout stops an endless malformed-response retry loop', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    await new Promise((resolve) => setTimeout(resolve, 50))
    return new Response('{', { status: 200 })
  })
  const events: AgentEvent[] = []
  const app = createFriday({
    ...options,
    transport,
    turnTimeoutMs: 20,
    onEvent: (e) => events.push(e),
  })
  expect((await app.run('hi')).status).toBe('cancelled')
  expect(calls).toBeLessThan(20)
  expect(events.at(-1)).toEqual({ type: 'error', code: 'turn_timeout', retryable: false })
})
test('a finite responseRetries limit still ends a persistently malformed provider', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    return new Response('{', { status: 200 })
  })
  const app = createFriday({ ...options, transport, limits: { responseRetries: 1 } })
  expect(await app.run('hi')).toMatchObject({
    status: 'failed',
    output: 'invalid_response',
  })
  expect(calls).toBe(2)
})

test('timeout errors retry twice with fresh deadlines and then succeed', async () => {
  let calls = 0
  const signals: AbortSignal[] = []
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    calls++
    signals.push(init!.signal!)
    if (calls <= 2)
      return new Promise<Response>((_, reject) => {
        const signal = init!.signal!
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    })
  })
  const app = createFriday({ ...options, transport, timeoutMs: 10 })
  expect(await app.run('hi')).toMatchObject({
    status: 'completed',
    output: 'recovered',
    step: 1,
    used: 2,
  })
  expect(calls).toBe(3)
  expect(new Set(signals).size).toBe(3)
  expect(signals[0]!.aborted).toBe(true)
  expect(signals[1]!.aborted).toBe(true)
  expect(signals[2]!.aborted).toBe(false)
})
test('consecutive timeouts fail after the default two retries', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    calls++
    return new Promise<Response>((_, reject) => {
      const signal = init!.signal!
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const app = createFriday({ ...options, transport, timeoutMs: 5 })
  expect(await app.run('hi')).toMatchObject({ status: 'failed', output: 'timeout' })
  expect(calls).toBe(3)
})
test('timeoutRetries zero disables timeout retries', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    calls++
    return new Promise<Response>((_, reject) => {
      const signal = init!.signal!
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const app = createFriday({
    ...options,
    transport,
    timeoutMs: 5,
    limits: { timeoutRetries: 0 },
  })
  expect(await app.run('hi')).toMatchObject({ status: 'failed', output: 'timeout' })
  expect(calls).toBe(1)
})
test('http_408 and http_504 retry as timeouts while http_429 keeps retry limits', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 408 }))
    .mockResolvedValueOnce(new Response(null, { status: 504 }))
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }],
        usage: { prompt_tokens: 1, completion_tokens: 2 },
      }),
    )
  const app = createFriday({ ...options, transport })
  expect(await app.run('hi')).toMatchObject({ status: 'completed', output: 'recovered' })
  expect(transport).toHaveBeenCalledTimes(3)
  const limited = vi.fn<typeof fetch>(async () => new Response(null, { status: 429 }))
  const denied = createFriday({ ...options, transport: limited })
  expect(await denied.run('hi')).toMatchObject({ status: 'failed', output: 'http_429' })
  expect(limited).toHaveBeenCalledTimes(1)
})
test('cancellation stops a timeout retry loop', async () => {
  let calls = 0
  let app: ReturnType<typeof createFriday>
  const provider: ModelProvider = {
    async *generate() {
      calls++
      if (calls === 2) app.cancel()
      yield { type: 'error', code: 'timeout', retryable: true }
    },
  }
  app = createFriday({ provider })
  expect((await app.run('hi')).status).toBe('cancelled')
  expect(calls).toBe(2)
})
test('turn timeout stops an endless timeout retry loop', async () => {
  let calls = 0
  const provider: ModelProvider = {
    async *generate(_input, { signal }) {
      calls++
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      })
      if (signal.aborted) return
      yield { type: 'error', code: 'timeout', retryable: true }
    },
  }
  const events: AgentEvent[] = []
  const app = createFriday({
    provider,
    limits: { timeoutRetries: Number.MAX_SAFE_INTEGER },
    turnTimeoutMs: 12,
    onEvent: (e) => events.push(e),
  })
  expect((await app.run('hi')).status).toBe('cancelled')
  expect(calls).toBeLessThanOrEqual(3)
  expect(events.at(-1)).toEqual({ type: 'error', code: 'turn_timeout', retryable: false })
})
test('a timed-out partial tool call is discarded and retried cleanly', async () => {
  let calls = 0
  const chunk = new TextEncoder().encode(
    'data: ' +
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'bad',
                  type: 'function',
                  function: { name: 'fs_write', arguments: '{"path":"a' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }) +
      '\n\n',
  )
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    if (calls === 1)
      return new Response(new ReadableStream({ start: (c) => c.enqueue(chunk) }), {
        headers: { 'content-type': 'text/event-stream' },
      })
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'clean' } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    })
  })
  const app = createFriday({
    ...options,
    transport,
    stream: true,
    timeoutMs: 10,
    body: new MockBody(),
    grants: ['fs.write'],
  })
  const result = await app.run('hi')
  expect(result).toMatchObject({ status: 'completed', output: 'clean', history: [] })
  expect(calls).toBe(2)
  expect(app.hands.calls).toHaveLength(0)
})
test('a timed-out partial text stream commits only the retried answer', async () => {
  let calls = 0
  const partial = new TextEncoder().encode(
    'data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' }, finish_reason: null }] }) + '\n\n',
  )
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    if (calls === 1)
      return new Response(new ReadableStream({ start: (c) => c.enqueue(partial) }), {
        headers: { 'content-type': 'text/event-stream' },
      })
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'final' } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    })
  })
  const events: AgentEvent[] = []
  const app = createFriday({
    ...options,
    transport,
    stream: true,
    timeoutMs: 10,
    onEvent: (e) => events.push(e),
  })
  const result = await app.run('hi')
  expect(result).toMatchObject({ status: 'completed', output: 'final', history: [] })
  expect(calls).toBe(2)
  expect(events.filter((e) => e.type === 'text.delta').map((e) => e.text)).toEqual([
    'partial',
    'final',
  ])
})

test('transport errors retry twice with fresh requests and then succeed', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    if (calls <= 2) throw Error('connection refused')
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'connected' } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    })
  })
  const app = createFriday({ ...options, transport })
  expect(await app.run('hi')).toMatchObject({
    status: 'completed',
    output: 'connected',
    step: 1,
    used: 2,
  })
  expect(calls).toBe(3)
})
test('consecutive transport errors fail after the default two retries', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    throw Error('connection refused')
  })
  const app = createFriday({ ...options, transport })
  expect(await app.run('hi')).toMatchObject({ status: 'failed', output: 'transport_error' })
  expect(calls).toBe(3)
})
test('timeoutRetries zero disables transport error retries', async () => {
  let calls = 0
  const transport = vi.fn<typeof fetch>(async () => {
    calls++
    throw Error('connection refused')
  })
  const app = createFriday({ ...options, transport, limits: { timeoutRetries: 0 } })
  expect(await app.run('hi')).toMatchObject({ status: 'failed', output: 'transport_error' })
  expect(calls).toBe(1)
})
test('cancellation stops a transport error retry loop', async () => {
  let calls = 0
  let app: ReturnType<typeof createFriday>
  const provider: ModelProvider = {
    async *generate() {
      calls++
      if (calls === 2) app.cancel()
      yield { type: 'error', code: 'transport_error', retryable: true }
    },
  }
  app = createFriday({ provider })
  expect((await app.run('hi')).status).toBe('cancelled')
  expect(calls).toBe(2)
})
test('a transport error retry never commits a partial tool call', async () => {
  let calls = 0
  const provider: ModelProvider = {
    async *generate() {
      calls++
      if (calls === 1) {
        yield { type: 'tool.delta', fragment: '{"path":"a' }
        yield { type: 'error', code: 'transport_error', retryable: true }
        return
      }
      yield { type: 'completed', usage: 1, reply: { kind: 'text', text: 'clean' } }
    },
  }
  const app = createFriday({
    provider,
    body: new MockBody(),
    grants: ['fs.write'],
  })
  const result = await app.run('hi')
  expect(result).toMatchObject({ status: 'completed', output: 'clean', history: [] })
  expect(calls).toBe(2)
  expect(app.hands.calls).toHaveLength(0)
})

const day = 24 * 3600000
function clocked(turnTimeoutMs?: number) {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const events: AgentEvent[] = []
  return {
    events,
    setup: {
      ...options,
      body: new MockBody(),
      grants: ['fs.write'],
      turnTimeoutMs,
      onEvent: (e: AgentEvent) => void events.push(e),
    },
  }
}
const late = { type: 'error', code: 'turn_timeout', retryable: false }
const write = ask('fs_write', { path: 'a', content: 'hello' })

test('a turn may take 999 minutes by default, then stops a silent model', async () => {
  const { setup, events } = clocked()
  const silent: ModelProvider = {
    async *generate() {
      await new Promise(() => {})
    },
  }
  const { baseURL: _, apiKey: __, model: ___, ...rest } = setup
  const run = createFriday({ ...rest, provider: silent })
  const done = run.run('wait')
  await vi.advanceTimersByTimeAsync(999 * 60000 - 1)
  expect(events).toEqual([])
  expect(run.expired.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect((await done).status).toBe('cancelled')
  expect(run.expired.aborted).toBe(true)
  expect(events).toEqual([late])
})
test('the limit also ends a review, even if the reviewer ignores the signal', async () => {
  const { setup, events } = clocked(1000)
  const session = createFridaySession({ ...setup, transport: mock(write, text) })
  const review = vi.fn((_: unknown, _signal: AbortSignal) => new Promise<boolean>(() => {}))
  const turn = session.send('write', review)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await turn).toMatchObject({ status: 'cancelled', approval: null })
  expect(review.mock.calls[0]![1].aborted).toBe(true)
  expect(events.at(-1)).toEqual(late)
  // The next turn gets its own limit.
  expect((await session.send('again')).status).toBe('completed')
  expect(vi.getTimerCount()).toBe(0)
})
test('an answer that arrives together with the limit runs nothing', async () => {
  const { setup } = clocked(1000)
  const session = createFridaySession({ ...setup, transport: mock(write) })
  const turn = session.send('write', async () => {
    vi.advanceTimersByTime(1000)
    return true
  })
  expect((await turn).status).toBe('cancelled')
  expect(setup.body.revision).toBe(0)
})
test('a finished turn has no limit left and a failing listener cannot keep one alive', async () => {
  const { setup, events } = clocked(1000)
  const run = createFriday({ ...setup, transport: mock(text) })
  await run.run('hello')
  const count = events.length
  await vi.advanceTimersByTimeAsync(day)
  expect(events).toHaveLength(count)
  const broken = createFriday({
    ...setup,
    body: new MockBody(),
    transport: mock(write),
    onEvent(e) {
      if (e.type === 'error') throw Error('closed')
    },
  })
  await broken.run('write')
  await vi.advanceTimersByTimeAsync(1000)
  expect(broken.replay().status).toBe('cancelled')
})
test('rejects unusable turn limits', () => {
  for (const turnTimeoutMs of [0, -1, 1.5, 2147483648])
    expect(() => createFriday({ ...options, turnTimeoutMs })).toThrow('INVALID_TURN_TIMEOUT')
})

test.each(['text', 'reasoning', 'tool arguments', 'one block'])(
  'stops a model response that never ends: %s',
  async (kind) => {
    const chunk = 'x'.repeat(300000)
    const closed = vi.fn()
    const provider: ModelProvider = {
      async *generate() {
        try {
          if (kind === 'one block')
            yield {
              type: 'completed',
              usage: 1,
              reply: { kind: 'text', text: chunk.repeat(4) },
            }
          while (true) {
            if (kind === 'text') yield { type: 'text.delta', text: chunk }
            else if (kind === 'reasoning') yield { type: 'reasoning.delta', text: chunk }
            else yield { type: 'tool.delta', fragment: chunk }
          }
        } finally {
          closed()
        }
      },
    }
    const events: AgentEvent[] = []
    const run = createFriday({ provider, onEvent: (e) => void events.push(e) })
    expect(await run.run('go')).toMatchObject({ status: 'failed', output: 'output_limit' })
    expect(events.at(-1)).toEqual({ type: 'error', code: 'output_limit', retryable: false })
    expect(events).toHaveLength(kind === 'one block' ? 1 : 4)
    expect(closed).toHaveBeenCalledOnce()
  },
)
test('the response limit applies to each model call, not to the whole turn', async () => {
  let calls = 0
  const provider: ModelProvider = {
    async *generate() {
      yield { type: 'reasoning.delta', text: 'x'.repeat(900000) }
      yield {
        type: 'completed',
        usage: 1,
        reply:
          ++calls < 4
            ? { kind: 'tool', action: { name: 'fs.read', args: { path: 'a' } } }
            : { kind: 'text', text: 'done' },
      }
    },
  }
  const run = createFriday({ provider, body: new MockBody({ a: '1' }), grants: ['fs.read'] })
  expect(await run.run('go')).toMatchObject({ status: 'completed', output: 'done' })
})

const image = { mime: 'image/png' as const, data: 'iVBORw0KGgo=' }
test('passes current and restored images to the model and rejects malformed attachments', async () => {
  const http = mock(text)
  await createFriday({
    ...options,
    transport: http,
    images: [{ ...image, extra: 'ignored' } as never],
    previous: [{ user: 'earlier', assistant: 'seen', images: [image] }],
  }).run('look')
  expect(JSON.parse(String(http.mock.calls[0]![1]!.body)).messages).toEqual([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'earlier' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      ],
    },
    { role: 'assistant', content: 'seen' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      ],
    },
  ])
  const empty = mock(text)
  await createFriday({ ...options, transport: empty, images: [] }).run('plain')
  expect(JSON.parse(String(empty.mock.calls[0]![1]!.body)).messages).toEqual([
    { role: 'user', content: 'plain' },
  ])
  for (const images of [
    'x',
    [null],
    ['x'],
    [{ mime: 'image/gif', data: 'x' }],
    [{ mime: 'image/png', data: 1 }],
    [{ mime: 'image/png', data: '' }],
  ])
    expect(() => createFriday({ ...options, transport: http, images: images as never })).toThrow(
      'INVALID_IMAGE',
    )
  for (const images of ['x', [{ mime: 'image/gif', data: 'x' }]])
    expect(() =>
      createFridaySession({
        ...options,
        transport: http,
        previous: [{ user: 'a', assistant: 'b', images } as never],
      }),
    ).toThrow('INVALID_HISTORY')
})

test('a session remembers images from the current turn for the next turn', async () => {
  const http = mock(text, text)
  const session = createFridaySession({ ...options, transport: http })
  await session.send('look', undefined, [image])
  await session.send('next')
  expect(JSON.parse(String(http.mock.calls[1]![1]!.body)).messages).toEqual([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      ],
    },
    { role: 'assistant', content: 'result' },
    { role: 'user', content: 'next' },
  ])
})
