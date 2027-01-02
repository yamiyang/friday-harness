import { expect, test, vi } from 'vitest'
import { openAICompatible, type CompatibleOptions } from '@friday/provider-compatible'
import type { ChatInput, ModelEvent } from '@friday/protocol'
const config = {
  baseURL: 'https://example.test/tenant/v1/',
  apiKey: 'test-secret',
  model: 'acme/chat',
  stream: false,
}
const input: ChatInput = {
  id: 'model-1',
  user: 'hi',
  history: [],
  prompt: 'compiled',
  tools: [],
  maxOutput: 32,
  definitions: [],
}
const signal = new AbortController().signal
async function collect(options: CompatibleOptions, data = input) {
  const events: ModelEvent[] = []
  for await (const e of openAICompatible(options).generate(data, { signal })) events.push(e)
  return events
}
const transport = (obj: unknown) => vi.fn<typeof fetch>(async () => Response.json(obj))
const json = {
  choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 5, completion_tokens: 2 },
}
test('use the supplied base path, model, bearer key and budget', async () => {
  const http = transport(json)
  const events = await collect({ ...config, transport: http })
  expect(events).toEqual([
    { type: 'text.delta', text: 'hi' },
    { type: 'usage', input: 5, output: 2 },
    { type: 'completed', reply: { kind: 'text', text: 'hi' }, usage: 2 },
  ])
  const [url, options] = http.mock.calls[0]!
  expect(url).toBe('https://example.test/tenant/v1/chat/completions')
  expect(options).toMatchObject({
    method: 'POST',
    headers: { Authorization: 'Bearer test-secret', 'Content-Type': 'application/json' },
    redirect: 'error',
  })
  expect(JSON.parse(String(options?.body))).toMatchObject({
    model: 'acme/chat',
    stream: false,
    max_completion_tokens: 32,
    messages: [{ role: 'user', content: 'hi' }],
  })
  expect(String(options?.body)).not.toContain('test-secret')
  expect(JSON.stringify(openAICompatible(config))).not.toContain('test-secret')
})
test.each([
  { apiKey: ' ' },
  { model: '' },
  { apiKey: 'a\nb' },
  { baseURL: 'broken' },
  { baseURL: 'ftp://bad' },
  { baseURL: 'http://remote.test' },
  { baseURL: 'https://a:b@bad' },
  { baseURL: 'https://bad?key=bad' },
  { baseURL: 'https://bad#path' },
  { timeoutMs: 0 },
  { timeoutMs: Infinity },
])('reject invalid config %j', (change) => {
  expect(() => openAICompatible({ ...config, ...change })).toThrow('INVALID_CONFIG')
})
test('allow loopback, opt in to LAN, support legacy max_tokens and reserve missing usage', async () => {
  for (const baseURL of [
    'http://localhost:8080/v1',
    'http://127.0.0.1/v1/',
    'http://[::1]:9090',
    'http://remote.test/v1',
  ]) {
    const http = transport({ choices: json.choices })
    const events = await collect({
      ...config,
      baseURL,
      transport: http,
      allowInsecureHTTP: baseURL.includes('remote'),
      tokenParameter: 'max_tokens',
    })
    expect(events.at(-1)).toMatchObject({ usage: 32 })
    expect(JSON.parse(String(http.mock.calls[0]![1]?.body)).max_tokens).toBe(32)
  }
})
test.each([
  [401, false],
  [403, false],
  [400, false],
  [408, true],
  [429, true],
  [503, true],
] as const)('status %d propagates no raw response', async (status, retryable) => {
  const events = await collect({
    ...config,
    transport: async () => new Response('test-secret', { status }),
  })
  expect(events).toEqual([{ type: 'error', code: 'http_' + status, retryable }])
})
test('normalize network errors without leaking exception details', async () => {
  const events = await collect({
    ...config,
    transport: async () => {
      throw Error('test-secret')
    },
  })
  expect(events).toEqual([{ type: 'error', code: 'transport_error', retryable: true }])
})
test('default transport is replaceable and cancellation is propagated', async () => {
  const mock = transport(json)
  vi.stubGlobal('fetch', mock)
  try {
    expect((await collect(config)).at(-1)?.type).toBe('completed')
  } finally {
    vi.unstubAllGlobals()
  }
  for (const reason of ['TimeoutError', 'AbortError']) {
    const controller = new AbortController()
    const port = openAICompatible({
      ...config,
      transport: async () => {
        controller.abort(new DOMException('', reason))
        throw Error('cancelled')
      },
    })
    const events = []
    for await (const e of port.generate(input, { signal: controller.signal })) events.push(e)
    expect(events[0]).toMatchObject({ code: reason === 'TimeoutError' ? 'timeout' : 'cancelled' })
  }
})
test.each([
  {},
  { choices: [] },
  { choices: [{ message: { content: null }, finish_reason: 'stop' }] },
  { choices: [{ message: { content: 'part' }, finish_reason: 'length' }] },
  { ...json, usage: { completion_tokens: -1, prompt_tokens: 0 } },
])('reject corrupt or truncated envelopes', async (obj) => {
  expect(await collect({ ...config, transport: transport(obj) })).toEqual([
    { type: 'error', code: 'invalid_response', retryable: true },
  ])
})
function sse(source: string) {
  const bytes = new TextEncoder().encode(source)
  return new Response(
    new ReadableStream({
      start(c) {
        for (const b of bytes) c.enqueue(Uint8Array.of(b))
        c.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
  )
}
const line = (obj: unknown) => 'data: ' + JSON.stringify(obj) + '\r\n\r\n'
const chunk = (delta: object, finish_reason: string | null = null) =>
  line({ choices: [{ delta, finish_reason }], usage: null })
const end = 'data: [DONE]\n\n'
test('SSE splits UTF-8, ignores comments, reports final empty-choice usage and settles once', async () => {
  const payload =
    ': hello\n\n' +
    chunk({ role: 'assistant' }) +
    chunk({ content: '你' }) +
    chunk({ content: '好' }) +
    chunk({}, 'stop') +
    line({ choices: [], usage: json.usage }) +
    end
  const http = vi.fn<typeof fetch>(async () => sse(payload))
  const events = await collect({ ...config, stream: true, transport: http })
  expect(events).toEqual([
    { type: 'text.delta', text: '你' },
    { type: 'text.delta', text: '好' },
    { type: 'usage', input: 5, output: 2 },
    { type: 'completed', reply: { kind: 'text', text: '你好' }, usage: 2 },
  ])
  expect(JSON.parse(String(http.mock.calls[0]?.[1]?.body))).toMatchObject({
    stream: true,
    stream_options: { include_usage: true },
  })
})
test('stream without usage charges the reserved amount', async () => {
  const events = await collect({
    ...config,
    stream: true,
    transport: async () => sse(chunk({ content: 'hi' }, 'stop') + end),
  })
  expect(events.at(-1)).toMatchObject({ usage: 32 })
})
test.each([
  chunk({ content: 'x' }, 'stop'),
  chunk({ content: 'x' }) + end,
  'data: {\n\n',
  end,
  chunk({}, 'length') + end,
  chunk({ content: 'bad' }, 'stop') + chunk({ content: 'again' }) + end,
  chunk({ content: 5 }, 'stop') + end,
  line({ error: { message: 'secret' } }) + end,
])('never commit incomplete or ambiguous SSE %i', async (data) => {
  const events = await collect({ ...config, stream: true, transport: async () => sse(data) })
  expect(events.at(-1)).toEqual({ type: 'error', code: 'invalid_response', retryable: true })
})
test('empty HTTP body fails closed', async () => {
  const events = await collect({
    ...config,
    stream: true,
    transport: async () => new Response(null, { headers: { 'content-type': 'text/event-stream' } }),
  })
  expect(events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_response' })
})
const read = { name: 'fs.read', fields: ['path'], approval: false, write: false }
const withTools = { ...input, tools: ['fs.read'], definitions: [read] }
const call = {
  type: 'function',
  id: 'call_17',
  function: { name: 'fs_read', arguments: '{"path":"VERSION"}' },
}
const toolReply = {
  choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [call] } }],
  usage: json.usage,
}
const action = { name: 'fs.read', providerCallId: 'call_17', args: { path: 'VERSION' } }
test('JSON tool schemas and provider-side correlation persist over turns', async () => {
  const http = transport(toolReply)
  const events = await collect({ ...config, transport: http }, withTools)
  expect(events.at(-1)).toEqual({ type: 'completed', reply: { kind: 'tool', action }, usage: 2 })
  const req = JSON.parse(String(http.mock.calls[0]?.[1]?.body))
  expect(req.parallel_tool_calls).toBe(false)
  expect(req.tools).toMatchObject([
    {
      type: 'function',
      function: {
        name: 'fs_read',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
  ])
  const follow = transport(json)
  await collect(
    { ...config, transport: follow },
    { ...withTools, history: [{ action, result: '2.0.0' }] },
  )
  expect(JSON.parse(String(follow.mock.calls[0]?.[1]?.body)).messages).toEqual([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: 'call_17', content: '2.0.0' },
  ])
})
test('streamed calls assemble arguments before offering a single action', async () => {
  const payload =
    chunk({
      tool_calls: [{ ...call, index: 0, function: { name: 'fs_read', arguments: '{"pa' } }],
    }) +
    chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"VERSION"}' } }] }) +
    chunk({}, 'tool_calls') +
    end
  const events = await collect(
    { ...config, stream: true, transport: async () => sse(payload) },
    withTools,
  )
  expect(events.map((e) => e.type)).toEqual(['tool.delta', 'tool.delta', 'completed'])
  expect(events.at(-1)).toMatchObject({ reply: { kind: 'tool', action } })
})
const secondCall = {
  type: 'function',
  id: 'call_18',
  function: { name: 'fs_read', arguments: '{"path":"README"}' },
}
const secondAction = { name: 'fs.read', providerCallId: 'call_18', args: { path: 'README' } }
async function eventsOf(port: ReturnType<typeof openAICompatible>, data: ChatInput) {
  const events: ModelEvent[] = []
  for await (const e of port.generate(data, { signal })) events.push(e)
  return events
}
test('parallel tool calls are offered one action per step without another request', async () => {
  const http = transport({
    choices: [
      { message: { content: null, tool_calls: [call, secondCall] }, finish_reason: 'tool_calls' },
    ],
    usage: json.usage,
  })
  const port = openAICompatible({ ...config, transport: http })
  const first = await eventsOf(port, withTools)
  expect(first.at(-1)).toEqual({
    type: 'completed',
    reply: { kind: 'tool', action },
    usage: 2,
  })
  const follow = await eventsOf(port, {
    ...withTools,
    id: 'model-2',
    history: [{ action, result: '2.0.0' }],
  })
  expect(follow).toEqual([
    { type: 'completed', reply: { kind: 'tool', action: secondAction }, usage: 0 },
  ])
  expect(http).toHaveBeenCalledOnce()
  http.mockResolvedValueOnce(Response.json(json))
  const final = await eventsOf(port, {
    ...withTools,
    id: 'model-3',
    history: [
      { action, result: '2.0.0' },
      { action: secondAction, result: 'readme' },
    ],
  })
  expect(final.at(-1)).toMatchObject({ reply: { kind: 'text', text: 'hi' } })
  expect(http).toHaveBeenCalledTimes(2)
  expect(JSON.parse(String(http.mock.calls[1]?.[1]?.body)).messages).toEqual([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: 'call_17', content: '2.0.0' },
    { role: 'assistant', content: null, tool_calls: [secondCall] },
    { role: 'tool', tool_call_id: 'call_18', content: 'readme' },
  ])
})
test('streamed parallel tool calls accumulate independently by index', async () => {
  const payload =
    chunk({
      tool_calls: [{ ...call, index: 0, function: { name: 'fs_read', arguments: '{"pa' } }],
    }) +
    chunk({
      tool_calls: [
        { ...secondCall, index: 1, function: { name: 'fs_read', arguments: '{"path":' } },
      ],
    }) +
    chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"VERSION"}' } }] }) +
    chunk({ tool_calls: [{ index: 1, function: { arguments: '"README"}' } }] }, 'tool_calls') +
    end
  const port = openAICompatible({ ...config, stream: true, transport: async () => sse(payload) })
  const first = await eventsOf(port, withTools)
  expect(first.at(-1)).toMatchObject({ reply: { kind: 'tool', action } })
  const follow = await eventsOf(port, {
    ...withTools,
    id: 'model-2',
    history: [{ action, result: '2.0.0' }],
  })
  expect(follow).toEqual([
    { type: 'completed', reply: { kind: 'tool', action: secondAction }, usage: 0 },
  ])
})
test('a queued call is dropped when its tool is no longer offered', async () => {
  const http = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      choices: [
        { message: { content: null, tool_calls: [call, secondCall] }, finish_reason: 'tool_calls' },
      ],
      usage: json.usage,
    }),
  )
  http.mockResolvedValueOnce(Response.json(json))
  const port = openAICompatible({ ...config, transport: http })
  await eventsOf(port, withTools)
  const follow = await eventsOf(port, {
    ...withTools,
    id: 'model-2',
    tools: [],
    definitions: [],
    history: [{ action, result: '2.0.0' }],
  })
  expect(http).toHaveBeenCalledTimes(2)
  expect(follow.at(-1)).toMatchObject({ reply: { kind: 'text', text: 'hi' } })
})
test('queued calls are evicted after the bounded window', async () => {
  let requests = 0
  const port = openAICompatible({
    ...config,
    transport: async () => {
      requests++
      if (requests > 65) return Response.json(json)
      const base = requests
      return Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { ...call, id: 'call_' + base + '_a' },
                { ...secondCall, id: 'call_' + base + '_b' },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: json.usage,
      })
    },
  })
  for (let i = 0; i < 65; i++) await eventsOf(port, { ...withTools, id: 'model-' + i, history: [] })
  const after = await eventsOf(port, {
    ...withTools,
    id: 'model-end',
    history: [
      {
        action: { name: 'fs.read', providerCallId: 'call_1_a', args: { path: 'VERSION' } },
        result: '2.0.0',
      },
    ],
  })
  expect(requests).toBe(66)
  expect(after.at(-1)).toMatchObject({ reply: { kind: 'text', text: 'hi' } })
  const fresh = await eventsOf(port, {
    ...withTools,
    id: 'model-fresh',
    history: [
      {
        action: { name: 'fs.read', providerCallId: 'call_65_a', args: { path: 'VERSION' } },
        result: '2.0.0',
      },
    ],
  })
  expect(requests).toBe(66)
  expect(fresh).toEqual([
    {
      type: 'completed',
      reply: {
        kind: 'tool',
        action: { name: 'fs.read', providerCallId: 'call_65_b', args: { path: 'README' } },
      },
      usage: 0,
    },
  ])
})
test('an aborted run never receives a queued call', async () => {
  const port = openAICompatible({
    ...config,
    transport: transport({
      choices: [
        { message: { content: null, tool_calls: [call, secondCall] }, finish_reason: 'tool_calls' },
      ],
      usage: json.usage,
    }),
  })
  await eventsOf(port, withTools)
  const c = new AbortController()
  c.abort()
  const events: ModelEvent[] = []
  for await (const e of port.generate(
    { ...withTools, id: 'model-2', history: [{ action, result: '2.0.0' }] },
    { signal: c.signal },
  ))
    events.push(e)
  expect(events).toEqual([{ type: 'error', code: 'cancelled', retryable: false }])
})
test.each([
  [call, call],
  [{ ...call, index: 1 }],
  [{ ...call, type: 'custom' }],
  [{ ...call, id: '' }],
  [call, null as unknown as typeof call],
  [call, { ...secondCall, function: null as unknown as typeof call.function }],
  [call, { ...secondCall, index: -1 }],
  [call, { ...secondCall, index: 1.5 }],
  [call, { ...secondCall, index: 1025 }],
  [],
])('reject malformed or ambiguous tool calls %#', async (...tools) => {
  const events = await collect(
    {
      ...config,
      transport: transport({
        choices: [{ message: { tool_calls: tools }, finish_reason: 'tool_calls' }],
      }),
    },
    withTools,
  )
  expect(events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_response' })
})
test.each([
  [
    { ...call, function: { ...call.function, arguments: '{' } },
    { name: 'fs.read', providerCallId: 'call_17', args: {}, invalid: true },
  ],
  [
    { ...call, function: { ...call.function, arguments: 'null' } },
    { name: 'fs.read', providerCallId: 'call_17', args: {}, invalid: true },
  ],
  [
    { ...call, function: { name: 'unknown', arguments: '{}' } },
    { name: 'unknown', providerCallId: 'call_17', args: {} },
  ],
  [
    { ...call, function: { name: '', arguments: '{}' } },
    { name: '', providerCallId: 'call_17', args: {} },
  ],
])('turn malformed arguments and unknown tools into tool actions %#', async (wire, expected) => {
  const events = await collect(
    {
      ...config,
      transport: transport({
        choices: [{ message: { tool_calls: [wire] }, finish_reason: 'tool_calls' }],
      }),
    },
    withTools,
  )
  expect(events.at(-1)).toMatchObject({
    type: 'completed',
    reply: { kind: 'tool', action: expected },
  })
})
test('wire aliases must be valid and unique', async () => {
  for (const name of ['bad name', 'fs_read']) {
    const http = transport(json)
    const result = await collect(
      { ...config, transport: http },
      { ...withTools, definitions: [read, { ...read, name }] },
    )
    expect(result.at(-1)).toMatchObject({ type: 'error', code: 'invalid_tools' })
    expect(http).not.toHaveBeenCalled()
  }
})
test('never execute a call hidden behind stop', async () => {
  const result = await collect(
    {
      ...config,
      transport: transport({
        choices: [{ message: { content: 'ok', tool_calls: [call] }, finish_reason: 'stop' }],
      }),
    },
    withTools,
  )
  expect(result.at(-1)?.type).toBe('error')
})
test('name-only first fragment does not end the tool request', async () => {
  const payload =
    chunk({ tool_calls: [{ id: call.id, function: { name: 'fs_read' } }] }) +
    chunk({ tool_calls: [{ function: { arguments: '{}' } }] }, 'tool_calls') +
    end
  const events = await collect(
    { ...config, stream: true, transport: async () => sse(payload) },
    withTools,
  )
  expect(events.at(-1)).toMatchObject({
    type: 'completed',
    reply: { kind: 'tool', action: { providerCallId: 'call_17' } },
  })
})
test.each([
  { apiKey: 1 },
  { model: {} },
  { apiKey: 'key\u0000' },
  { tokenParameter: 'model' },
  { stream: 'false' },
  { baseURL: 'http://remote.test', allowInsecureHTTP: 'false' },
  { baseURL: 'https://example.test/v1?' },
  { baseURL: 'https://example.test/v1#' },
])('reject unsafe settings supplied by a JavaScript caller %#', (change) => {
  expect(() => openAICompatible({ ...config, ...change } as CompatibleOptions)).toThrow(
    'INVALID_CONFIG',
  )
})
test('release unused error responses without reading the body', async () => {
  const cancel = vi.fn()
  for (const body of [new ReadableStream({ cancel }), null]) {
    const result = await collect({
      ...config,
      transport: async () => new Response(body, { status: 401 }),
    })
    expect(result.at(-1)).toMatchObject({ code: 'http_401' })
  }
  expect(cancel).toHaveBeenCalledOnce()
})
test.each([
  { ...call, id: 43 },
  { ...call, function: { ...call.function, arguments: ['{"path":"x"}'] } },
  { ...call, function: { ...call.function, name: ['fs_read'] } },
])('reject coerced call fields %#', async (bad) => {
  const result = await collect(
    {
      ...config,
      transport: transport({
        choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [bad] } }],
      }),
    },
    withTools,
  )
  expect(result.at(-1)).toMatchObject({ code: 'invalid_response' })
})
test('a compatible text response can use an explicit empty tool list', async () => {
  const result = await collect({
    ...config,
    transport: transport({
      choices: [{ finish_reason: 'stop', message: { content: 'text', tool_calls: [] } }],
    }),
  })
  expect(result.at(-1)).toMatchObject({ type: 'completed', reply: { text: 'text' } })
})
test.each([
  { choices: { length: 1, 0: toolReply.choices[0] } },
  { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: { length: 1, 0: call } } }] },
])('array-like objects cannot propose actions %#', async (data) => {
  const result = await collect({ ...config, transport: transport(data) }, withTools)
  expect(result.at(-1)).toMatchObject({ type: 'error', code: 'invalid_response' })
})
test('reject a late response even when the injected transport ignored the abort', async () => {
  const c = new AbortController()
  const port = openAICompatible({
    ...config,
    transport: async () => {
      c.abort()
      return Response.json(json)
    },
  })
  const events = []
  for await (const ev of port.generate(input, { signal: c.signal })) events.push(ev)
  expect(events).toEqual([{ type: 'error', code: 'cancelled', retryable: false }])
})

test('display deltas stream as soon as they arrive and never enter the answer or usage', async () => {
  const frames = [
    chunk({ reasoning_content: 'Reading…', reasoning: 'duplicate' }),
    chunk({ reasoning: '\n\t' }),
    chunk({ reasoning_content: 'Ready', content: 'answer' }, 'stop'),
    line({ choices: [], usage: json.usage }) + end,
  ]
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const frame = frames.shift()
        if (frame) controller.enqueue(new TextEncoder().encode(frame))
        else controller.close()
      },
    },
    { highWaterMark: 0 },
  )
  const port = openAICompatible({
    ...config,
    stream: true,
    transport: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  })
  const events = port.generate(input, { signal })[Symbol.asyncIterator]()
  expect((await events.next()).value).toEqual({ type: 'reasoning.delta', text: 'Reading…' })
  expect(frames).toHaveLength(3)
  expect((await events.next()).value).toEqual({ type: 'reasoning.delta', text: '\n\t' })
  expect((await events.next()).value).toEqual({ type: 'reasoning.delta', text: 'Ready' })
  expect((await events.next()).value).toEqual({ type: 'text.delta', text: 'answer' })
  expect((await events.next()).value).toEqual({ type: 'usage', input: 5, output: 2 })
  expect((await events.next()).value).toEqual({
    type: 'completed',
    reply: { kind: 'text', text: 'answer' },
    usage: 2,
  })
  expect((await events.next()).done).toBe(true)
})

test.each([
  { reasoning_content: null, reasoning: '' },
  { reasoning_content: [], reasoning: { text: 'unrecognized' } },
  { reasoning_content: 42, reasoning: false },
  { reasoning_details: [{ text: 'metadata' }] },
])('ignore empty and non-text reasoning fields %#', async (fields) => {
  expect(
    await collect({
      ...config,
      transport: transport({
        choices: [{ message: { ...fields, content: 'ok' }, finish_reason: 'stop' }],
      }),
    }),
  ).toEqual([
    { type: 'text.delta', text: 'ok' },
    { type: 'completed', reply: { kind: 'text', text: 'ok' }, usage: 32 },
  ])
})

test.each([
  { reasoning_content: 'Checking' },
  { reasoning: 'Checking' },
  { reasoning_content: '', reasoning: 'Checking' },
  { reasoning_content: {}, reasoning: 'Checking' },
])(
  'JSON display events preserve tool arguments, call identity and token fallback %#',
  async (fields) => {
    const events = await collect(
      {
        ...config,
        transport: transport({
          choices: [
            {
              message: { ...fields, content: null, tool_calls: [call] },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      },
      withTools,
    )
    expect(events).toEqual([
      { type: 'reasoning.delta', text: 'Checking' },
      { type: 'tool.delta', fragment: call.function.arguments },
      { type: 'completed', reply: { kind: 'tool', action }, usage: 32 },
    ])
  },
)

test('a display delta alone cannot complete a response', async () => {
  const events = await collect({
    ...config,
    stream: true,
    transport: async () => sse(chunk({ reasoning_content: 'Waiting' }, 'stop') + end),
  })
  expect(events).toEqual([
    { type: 'reasoning.delta', text: 'Waiting' },
    { type: 'error', code: 'invalid_response', retryable: true },
  ])
})

test('aborting after a display delta suppresses text from the same response', async () => {
  const c = new AbortController()
  const port = openAICompatible({
    ...config,
    transport: transport({
      choices: [{ message: { reasoning: 'Working', content: 'late' }, finish_reason: 'stop' }],
    }),
  })
  const events: ModelEvent[] = []
  for await (const event of port.generate(input, { signal: c.signal })) {
    events.push(event)
    c.abort()
  }
  expect(events).toEqual([
    { type: 'reasoning.delta', text: 'Working' },
    { type: 'error', code: 'cancelled', retryable: false },
  ])
})

test('streamed provider display text is independent of fragmented tool arguments', async () => {
  const payload =
    chunk({
      reasoning_content: 'Reading VERSION',
      tool_calls: [{ ...call, function: { name: 'fs_read', arguments: '{"path":' } }],
    }) +
    chunk({ tool_calls: [{ function: { arguments: '"VERSION"}' } }] }, 'tool_calls') +
    end
  const events = await collect(
    { ...config, stream: true, transport: async () => sse(payload) },
    withTools,
  )
  expect(events).toEqual([
    { type: 'reasoning.delta', text: 'Reading VERSION' },
    { type: 'tool.delta', fragment: '{"path":' },
    { type: 'tool.delta', fragment: '"VERSION"}' },
    { type: 'completed', reply: { kind: 'tool', action }, usage: 32 },
  ])
})

// Keep the mocked wire open until the test gives up or the adapter cancels the reader.
function pendingResponse(
  prefix: string,
  cancel: () => Promise<void>,
  type = 'text/event-stream',
  status = 200,
) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      if (prefix) c.enqueue(new TextEncoder().encode(prefix))
    },
    cancel,
  })
  return new Response(body, { status, headers: { 'content-type': type } })
}
const never = <T>() => new Promise<T>(() => {})
const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve))

test.each(['hanging', 'rejected'] as const)(
  'a valid stream commits without waiting for %s reader shutdown',
  async (kind) => {
    const cancel = vi.fn(() =>
      kind === 'hanging' ? never<void>() : Promise.reject(Error('cleanup')),
    )
    const pending = collect({
      ...config,
      stream: true,
      transport: async () =>
        pendingResponse(
          chunk({ content: '你好' }, 'stop') + line({ choices: [], usage: json.usage }) + end,
          cancel,
        ),
    })
    expect(await Promise.race([pending, nextTick()])).toEqual([
      { type: 'text.delta', text: '你好' },
      { type: 'usage', input: 5, output: 2 },
      { type: 'completed', reply: { kind: 'text', text: '你好' }, usage: 2 },
    ])
    expect(cancel).toHaveBeenCalledOnce()
  },
)

test('error status wins even when cancelling its unread body hangs', async () => {
  const cancel = vi.fn(never<void>)
  const pending = collect({
    ...config,
    transport: async () => pendingResponse('', cancel, 'application/json', 429),
  })
  expect(await Promise.race([pending, nextTick()])).toEqual([
    { type: 'error', code: 'http_429', retryable: true },
  ])
  expect(cancel).toHaveBeenCalledOnce()
})

test.each(['transport', 'json', 'sse', 'unterminated-tool'] as const)(
  'honor the request deadline even when a stalled %s ignores the abort signal',
  async (kind) => {
    const clock = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(clock.signal)
    const cancel = vi.fn(never<void>)
    const data =
      kind === 'unterminated-tool'
        ? chunk({ tool_calls: [call] }, 'tool_calls')
        : chunk({ content: '你好' })
    const transport: typeof fetch = async () => {
      if (kind === 'transport') return never<Response>()
      if (kind === 'json') return pendingResponse('{', cancel, 'application/json')
      return pendingResponse(data, cancel)
    }
    try {
      const request = collect({ ...config, stream: true, transport }, withTools)
      await nextTick()
      clock.abort(new DOMException('', 'TimeoutError'))
      const events = await Promise.race([request, nextTick()])
      expect(events?.at(-1)).toEqual({ type: 'error', code: 'timeout', retryable: true })
      expect(events?.some((e) => e.type === 'completed')).toBe(false)
      if (kind === 'sse' || kind === 'unterminated-tool') expect(cancel).toHaveBeenCalledOnce()
    } finally {
      timeout.mockRestore()
    }
  },
)

test('a caller can stop a stuck body read after the provider emitted a partial answer', async () => {
  const cancel = vi.fn(never<void>)
  const c = new AbortController()
  const port = openAICompatible({
    ...config,
    stream: true,
    transport: async () => pendingResponse(chunk({ content: 'hello' }), cancel),
  })
  const iterator = port.generate(input, { signal: c.signal })[Symbol.asyncIterator]()
  expect((await iterator.next()).value).toEqual({ type: 'text.delta', text: 'hello' })
  const result = iterator.next()
  await nextTick()
  c.abort()
  expect(await Promise.race([result, nextTick()])).toEqual({
    done: false,
    value: { type: 'error', code: 'cancelled', retryable: false },
  })
  expect(cancel).toHaveBeenCalledOnce()
})

test('a compatible gateway can delimit its terminal marker with a single CRLF and keep the connection open', async () => {
  const cancel = vi.fn(never<void>)
  const pending = collect({
    ...config,
    stream: true,
    transport: async () =>
      pendingResponse(chunk({ content: 'ok' }, 'stop') + 'data: [DONE]\r\n', cancel),
  })
  const events = await Promise.race([pending, nextTick()])
  expect(events?.at(-1)).toEqual({
    type: 'completed',
    reply: { kind: 'text', text: 'ok' },
    usage: 32,
  })
  expect(cancel).toHaveBeenCalledOnce()
})

const textStop = { ...config, stream: true, allowTextStop: true }
test('explicit text-stop compatibility accepts an orderly EOF after a final stop and usage', async () => {
  const frames =
    chunk({ content: 'yes' }) +
    line({ choices: [{ finish_reason: 'stop' }] }) +
    line({ choices: [], usage: json.usage })
  expect(await collect({ ...textStop, transport: async () => sse(frames) })).toEqual([
    { type: 'text.delta', text: 'yes' },
    { type: 'usage', input: 5, output: 2 },
    { type: 'completed', reply: { kind: 'text', text: 'yes' }, usage: 2 },
  ])
})

test('wait briefly for late token accounting before accepting a text stop on an open connection', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    let wire!: ReadableStreamDefaultController<Uint8Array>
    const cancel = vi.fn(never<void>)
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        wire = c
        c.enqueue(new TextEncoder().encode(chunk({ content: 'text' }, 'stop')))
      },
      cancel,
    })
    const request = collect({
      ...textStop,
      transport: async () =>
        new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    })
    await nextTick()
    await vi.advanceTimersByTimeAsync(900)
    expect(cancel).not.toHaveBeenCalled()
    wire.enqueue(new TextEncoder().encode(line({ choices: [], usage: json.usage })))
    await vi.advanceTimersByTimeAsync(100)
    expect(await Promise.race([request, nextTick()])).toEqual([
      { type: 'text.delta', text: 'text' },
      { type: 'usage', input: 5, output: 2 },
      { type: 'completed', reply: { kind: 'text', text: 'text' }, usage: 2 },
    ])
    expect(cancel).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

test('an explicit text stop without usage reserves the full amount', async () => {
  const events = await collect({
    ...textStop,
    transport: async () => sse(chunk({ content: 'text' }, 'stop')),
  })
  expect(events.at(-1)).toEqual({
    type: 'completed',
    reply: { kind: 'text', text: 'text' },
    usage: 32,
  })
})

test.each([
  chunk({ content: 'text' }),
  chunk({ content: '' }, 'stop'),
  chunk({ content: 'text' }, 'length'),
  chunk({ content: 'text' }, 'stop') + chunk({ content: 'extra' }),
  chunk({ content: 'text' }, 'stop') + 'data: {',
  chunk({ content: 'text', tool_calls: [call] }, 'stop'),
  chunk({ tool_calls: [call] }, 'tool_calls'),
  chunk({ content: 'text' }, 'stop') + line({ error: { message: 'failed' } }),
])('text-stop compatibility still rejects incomplete or ambiguous streams %#', async (data) => {
  const events = await collect({ ...textStop, transport: async () => sse(data) }, withTools)
  expect(events.at(-1)).toEqual({ type: 'error', code: 'invalid_response', retryable: true })
  expect(events.some((e) => e.type === 'completed')).toBe(false)
})
test('ambiguous text stop options fail closed at configuration time', () => {
  expect(() =>
    openAICompatible({ ...config, allowTextStop: 'false' } as unknown as CompatibleOptions),
  ).toThrow('INVALID_CONFIG')
})

test('release a late response after cancellation when transport ignores abort', async () => {
  const clock = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(clock.signal)
  const cancel = vi.fn(never<void>)
  let finish!: (response: Response) => void
  try {
    const task = collect({
      ...textStop,
      transport: async () =>
        new Promise<Response>((resolve) => {
          finish = resolve
        }),
    })
    clock.abort(new DOMException('', 'TimeoutError'))
    expect(await Promise.race([task, nextTick()])).toEqual([
      { type: 'error', code: 'timeout', retryable: true },
    ])
    finish(pendingResponse('', cancel))
    await nextTick()
    expect(cancel).toHaveBeenCalledOnce()
  } finally {
    timeout.mockRestore()
  }
})

test('a compatible text stop can tolerate an explicit marker cut short at EOF before the trailing newline', async () => {
  const events = await collect({
    ...textStop,
    transport: async () => sse(chunk({ content: 'ok' }, 'stop') + 'data:[DONE]'),
  })
  expect(events.at(-1)).toEqual({
    type: 'completed',
    reply: { kind: 'text', text: 'ok' },
    usage: 32,
  })
})

test.each([
  chunk({ tool_calls: [call] }, 'tool_calls') + 'data: [DONE]\ndata: unexpected\n\n',
  chunk({ tool_calls: [call] }) + line({ choices: [{ finish_reason: 'tool_calls' }] }) + end,
  chunk({ tool_calls: [call] }) +
    line({ choices: [{ finish_reason: 'tool_calls', delta: 5 }] }) +
    end,
  chunk({ tool_calls: [call] }) +
    line({ choices: [{ finish_reason: 'tool_calls', delta: [] }] }) +
    end,
])('text compatibility cannot relax tool stream validation %#', async (data) => {
  const events = await collect({ ...textStop, transport: async () => sse(data) }, withTools)
  expect(events.at(-1)).toEqual({ type: 'error', code: 'invalid_response', retryable: true })
})

test.each([400, 422])('only a rejected reasoning control falls back once on %i', async (status) => {
  const http = transport(json).mockResolvedValueOnce(
    Response.json(
      { error: { param: 'reasoning_effort', message: 'unsupported parameter' } },
      { status },
    ),
  )
  const provider = openAICompatible({ ...config, transport: http })
  for (let i = 0; i < 2; i++) {
    const events = []
    for await (const e of provider.generate({ ...input, reasoningEffort: 'high' }, { signal }))
      events.push(e)
    expect(events.at(-1)?.type).toBe('completed')
  }
  const requests = http.mock.calls.map(([, opts]) => JSON.parse(String(opts!.body)))
  expect(requests).toHaveLength(3)
  expect(requests[0]).toEqual({ ...requests[1], reasoning_effort: 'high' })
  expect(requests[2]).toEqual(requests[1])
})
test('unrelated validation errors do not trigger further requests', async () => {
  const http = transport(json).mockResolvedValueOnce(new Response('invalid model', { status: 400 }))
  expect(
    await collect({ ...config, transport: http }, { ...input, reasoningEffort: 'low' }),
  ).toMatchObject([{ code: 'http_400' }])
  expect(http).toHaveBeenCalledOnce()
  expect(JSON.parse(String(http.mock.calls[0]![1]!.body)).reasoning_effort).toBe('low')
})

test('bounded backoff repeats rejected requests within one deadline without adding messages', async () => {
  const http = transport(json)
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(new Response('busy', { status: 503 }))
  expect((await collect({ ...config, transport: http, retryRejected: true })).at(-1)?.type).toBe(
    'completed',
  )
  expect(http).toHaveBeenCalledTimes(3)
  expect(new Set(http.mock.calls.map(([, init]) => init!.signal)).size).toBe(1)
  expect(new Set(http.mock.calls.map(([, init]) => init!.body)).size).toBe(1)
})
test('rejection attempts and reasoning fallback share a cap; ambiguous failures never replay', async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('unsupported reasoning_effort', { status: 400 }))
    .mockImplementation(async () => new Response('busy', { status: 503 }))
  expect(
    await collect(
      { ...config, transport: http, retryRejected: true },
      { ...input, reasoningEffort: 'high' },
    ),
  ).toMatchObject([{ code: 'http_503' }])
  expect(http).toHaveBeenCalledTimes(3)
  const lost = vi.fn<typeof fetch>().mockRejectedValue(Error())
  await collect({ ...config, transport: lost, retryRejected: true })
  expect(lost).toHaveBeenCalledOnce()
})
test('abort prevents another rejected request from being sent', async () => {
  const http = transport(json).mockResolvedValueOnce(new Response(null, { status: 503 }))
  await collect({ ...config, timeoutMs: 5, transport: http, retryRejected: true })
  expect(http).toHaveBeenCalledOnce()
})

const image = { mime: 'image/png' as const, data: 'iVBORw0KGgo=' }
test('sends current and prior images as OpenAI multimodal content and degrades when vision is off', async () => {
  const request = {
    ...input,
    user: 'look',
    images: [image],
    previous: [{ user: 'earlier', assistant: 'seen', images: [image] }],
  }
  const http = transport(json)
  await collect({ ...config, transport: http }, request)
  expect(JSON.parse(String(http.mock.calls[0]![1]?.body)).messages).toEqual([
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
  const degraded = transport(json)
  await collect(
    { ...config, transport: degraded, vision: false },
    {
      ...input,
      user: '',
      images: [image],
      previous: [{ user: 'earlier', assistant: 'seen', images: [image] }],
    },
  )
  expect(JSON.parse(String(degraded.mock.calls[0]![1]?.body)).messages).toEqual([
    { role: 'user', content: 'earlier\n[图片]' },
    { role: 'assistant', content: 'seen' },
    { role: 'user', content: '[图片]' },
  ])
})
test('rejects a non-boolean vision option', () => {
  expect(() => openAICompatible({ ...config, vision: 'yes' as never })).toThrow('INVALID_CONFIG')
})


test('optional tool fields are omitted from required provider schema', async () => {
  const http = transport(json)
  const definition = { ...read, fields: ['path', 'content'], optional: ['content'] }
  await collect({ ...config, transport: http }, { ...withTools, definitions: [definition] })
  const req = JSON.parse(String(http.mock.calls[0]?.[1]?.body))
  expect(req.tools[0].function.parameters).toMatchObject({
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  })
})
