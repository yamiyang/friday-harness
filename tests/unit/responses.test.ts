import { expect, test, vi } from 'vitest'
import * as compatible from '@friday/provider-compatible'
import type { ChatInput, ModelEvent, ModelProvider } from '@friday/protocol'

const input: ChatInput = {
  id: 'model-1',
  user: 'hello',
  history: [],
  prompt: '',
  tools: [],
  definitions: [],
  maxOutput: 32,
}

function stream(...events: object[]) {
  return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

type Options = compatible.ChatGPTOptions
async function run(options: Options, request = input, signal = new AbortController().signal) {
  const create = Reflect.get(compatible, 'openAIChatGPT') as (options: Options) => ModelProvider
  expect(create).toBeTypeOf('function')
  const events: ModelEvent[] = []
  for await (const event of create(options).generate(request, { signal })) events.push(event)
  return events
}

test('a signed-in provider streams a stateless public Responses request with a host-supplied token', async () => {
  const transport = vi.fn<typeof fetch>(async () =>
    stream(
      { type: 'response.output_text.delta', delta: 'hi' },
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }],
          usage: { input_tokens: 7, output_tokens: 2 },
        },
      },
    ),
  )
  expect(
    await run(
      { model: 'available', accessToken: async () => 'mock-token', transport },
      {
        ...input,
        system: 'instructions',
        context: 'memory',
        previous: [{ user: 'old', assistant: 'reply' }],
      },
    ),
  ).toEqual([
    { type: 'text.delta', text: 'hi' },
    { type: 'usage', input: 7, output: 2 },
    { type: 'completed', usage: 2, reply: { kind: 'text', text: 'hi' } },
  ])
  const [url, request] = transport.mock.calls[0]!
  expect(url).toBe('https://api.openai.com/v1/responses')
  expect(request).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer mock-token' },
  })
  expect(JSON.parse(String(request?.body))).toEqual({
    model: 'available',
    stream: true,
    store: false,
    instructions: 'instructions',
    input: [
      { role: 'user', content: 'old' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'memory' },
      { role: 'user', content: 'hello' },
    ],
  })
})

const tools = [
  {
    name: 'memory.read',
    fields: ['ref'],
    description: 'Read a memory',
    write: false,
    approval: false,
  },
]
const usage = { input_tokens: 5, output_tokens: 3 }
const done = (output: unknown[], measured = usage) => ({
  type: 'response.completed',
  response: { output, usage: measured },
})
const text = {
  type: 'message',
  content: [{ type: 'output_text', text: 'ok' }, { type: 'refusal' }],
}
const call = {
  type: 'function_call',
  name: 'memory_read',
  call_id: 'call_x',
  arguments: '{"ref":"abc"}',
}
const create = (transport: typeof fetch = async () => stream(done([text]))) => ({
  model: 'available',
  accessToken: async () => 'mock-token',
  transport,
})

test('translate native tool calls and matching results without executing tools', async () => {
  const transport = vi.fn<typeof fetch>(async () =>
    stream(
      { type: 'response.created' },
      { type: 'response.function_call_arguments.delta', delta: '{"ref"' },
      done([call]),
    ),
  )
  expect(
    await run(create(transport), {
      ...input,
      definitions: [...tools, { ...tools[0]!, name: 'introspect', description: undefined }],
      reasoningEffort: 'high',
      history: [
        {
          action: { name: 'memory.read', args: { ref: 'prior' }, providerCallId: 'call_prior' },
          result: 'answer',
        },
      ],
    }),
  ).toEqual([
    { type: 'tool.delta', fragment: '{"ref"' },
    { type: 'usage', input: 5, output: 3 },
    {
      type: 'completed',
      usage: 3,
      reply: {
        kind: 'tool',
        action: { name: 'memory.read', args: { ref: 'abc' }, providerCallId: 'call_x' },
      },
    },
  ])
  const data = JSON.parse(String(transport.mock.calls[0]![1]?.body))
  expect(data).toMatchObject({
    reasoning: { effort: 'high' },
    parallel_tool_calls: false,
    tools: [
      {
        type: 'namespace',
        name: 'friday',
        tools: [
          { name: 'memory_read', strict: true, parameters: { required: ['ref'] } },
          { name: 'introspect', description: 'introspect' },
        ],
      },
    ],
  })
  expect(data.input.slice(-2)).toEqual([
    {
      type: 'function_call',
      name: 'memory_read',
      namespace: 'friday',
      arguments: '{"ref":"prior"}',
      call_id: 'call_prior',
    },
    { type: 'function_call_output', call_id: 'call_prior', output: 'answer' },
  ])
})

test.each([
  [stream({ type: 'response.output_text.delta', delta: 3 }, done([text])), 'success'],
  [stream({ type: 'response.function_call_arguments.delta', delta: 3 }, done([text])), 'success'],
  [
    stream({
      type: 'response.failed',
      response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } },
    }),
    'http_429',
  ],
  [
    stream({
      type: 'response.failed',
      response: { error: { code: 'subscription_sharing_usage_unavailable' } },
    }),
    'http_429',
  ],
  [stream({ type: 'response.failed', response: {} }), 'invalid_response'],
  [stream({ type: 'response.incomplete' }), 'output_limit'],
  [stream(done([text], { ...usage, output_tokens: 33 })), 'output_limit'],
  [stream(done([text], { ...usage, output_tokens: -1 })), 'invalid_response'],
  [stream(done([text], { ...usage, input_tokens: -1 })), 'invalid_response'],
  [stream(done([])), 'invalid_response'],
  [stream(done([call, call])), 'invalid_response'],
  [stream(done([{ ...call, call_id: '' }])), 'invalid_response'],
  [
    new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
    'invalid_response',
  ],
  [
    new Response('data: [DONE]\n', { headers: { 'Content-Type': 'text/event-stream' } }),
    'invalid_response',
  ],
  [new Response('denied', { status: 401 }), 'http_401'],
  [new Response(null, { status: 429 }), 'http_429'],
] as const)('make incomplete, rejected and malformed results terminal', async (response, code) => {
  const events = await run(
    create(async () => response),
    { ...input, definitions: tools },
  )
  expect(events.at(-1)).toMatchObject(
    code === 'success' ? { type: 'completed' } : { type: 'error', code },
  )
})


test('unknown tools and malformed arguments become tool actions for the harness to report', async () => {
  expect(await run(create(async () => stream(done([{ ...call, name: 'unregistered' }]))), { ...input, definitions: tools })).toEqual([
    { type: 'usage', input: 5, output: 3 },
    {
      type: 'completed',
      usage: 3,
      reply: {
        kind: 'tool',
        action: { name: 'unregistered', providerCallId: 'call_x', args: {} },
      },
    },
  ])
  for (const arguments_ of ['null', '3', '[]', '{']) {
    expect(
      await run(
        create(async () => stream(done([{ ...call, arguments: arguments_ }]))),
        { ...input, definitions: tools },
      ),
    ).toEqual([
      { type: 'usage', input: 5, output: 3 },
      {
        type: 'completed',
        usage: 3,
        reply: {
          kind: 'tool',
          action: { name: 'memory.read', providerCallId: 'call_x', args: {}, invalid: true },
        },
      },
    ])
  }
})

test('a missing call id stays an invalid response', async () => {
  const events = await run(
    create(async () => stream(done([{ ...call, call_id: '' }]))),
    { ...input, definitions: tools },
  )
  expect(events.at(-1)).toEqual({ type: 'error', code: 'invalid_response', retryable: true })
})

test('reject invalid tools before transport and distinguish cancellation, timeout and transport errors', async () => {
  const failed = vi.fn<typeof fetch>(async () => {
    throw Error('synthetic network error')
  })
  for (const definitions of [[...tools, ...tools], [{ ...tools[0]!, name: 'bad tool' }]]) {
    expect(await run(create(failed), { ...input, definitions })).toMatchObject([
      { code: 'transport_error' },
    ])
    expect(failed).not.toHaveBeenCalled()
  }
  expect(await run(create(failed))).toMatchObject([
    { code: 'transport_error', retryable: true },
  ])
  expect(await run(create(failed), input, AbortSignal.abort())).toMatchObject([
    { code: 'cancelled' },
  ])
  const controller = new AbortController()
  expect(
    await run(
      {
        ...create(failed),
        accessToken: async () => {
          controller.abort()
          return 'mock'
        },
      },
      input,
      controller.signal,
    ),
  ).toMatchObject([{ code: 'cancelled' }])
  const waiting = vi.fn<typeof fetch>(
    async (_, init) =>
      new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })
      }),
  )
  expect(await run({ ...create(waiting), timeoutMs: 5 })).toMatchObject([
    { code: 'timeout', retryable: true },
  ])
})

test('gateway timeout statuses are retryable while other HTTP errors stay nonretryable', async () => {
  const transport = async (url: string) => new Response(null, { status: Number(url) })
  for (const status of [408, 504]) {
    const events = await run({
      model: 'm',
      accessToken: async () => 'token',
      transport: (async () => new Response(null, { status })) as typeof fetch,
    })
    expect(events.at(-1)).toEqual({ type: 'error', code: 'http_' + status, retryable: true })
  }
  for (const status of [401, 429, 503]) {
    const events = await run({
      model: 'm',
      accessToken: async () => 'token',
      transport: (async () => new Response(null, { status })) as typeof fetch,
    })
    expect(events.at(-1)).toEqual({ type: 'error', code: 'http_' + status, retryable: false })
  }
  void transport
})

test.each([{ model: ' ' }, { timeoutMs: 0 }, { timeoutMs: 1.5 }, { timeoutMs: 2147483648 }])(
  'reject invalid config %j',
  (options) => {
    expect(() => compatible.openAIChatGPT({ ...create(), ...options })).toThrow('INVALID_CONFIG')
  },
)

test('sends current and prior images as Responses multimodal input and degrades when vision is off', async () => {
  const image = { mime: 'image/jpeg' as const, data: 'aGVsbG8=' }
  const request = {
    ...input,
    user: 'look',
    images: [image],
    previous: [{ user: 'earlier', assistant: 'seen', images: [image] }],
  }
  const transport = vi.fn<typeof fetch>(async () =>
    stream(
      { type: 'response.output_text.delta', delta: 'hi' },
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }],
          usage: { input_tokens: 7, output_tokens: 2 },
        },
      },
    ),
  )
  await run({ model: 'available', accessToken: async () => 'mock-token', transport }, request)
  expect(JSON.parse(String(transport.mock.calls[0]![1]?.body)).input).toEqual([
    {
      role: 'user',
      content: [
        { type: 'input_text', text: 'earlier' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,aGVsbG8=' },
      ],
    },
    { role: 'assistant', content: 'seen' },
    {
      role: 'user',
      content: [
        { type: 'input_text', text: 'look' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,aGVsbG8=' },
      ],
    },
  ])
  const degraded = vi.fn<typeof fetch>(async () =>
    stream(
      { type: 'response.output_text.delta', delta: 'hi' },
      {
        type: 'response.completed',
        response: {
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }],
          usage: { input_tokens: 7, output_tokens: 2 },
        },
      },
    ),
  )
  await run(
    { model: 'available', accessToken: async () => 'mock-token', transport: degraded, vision: false },
    {
      ...input,
      user: '',
      images: [image],
      previous: [{ user: 'earlier', assistant: 'seen', images: [image] }],
    },
  )
  expect(JSON.parse(String(degraded.mock.calls[0]![1]?.body)).input).toEqual([
    { role: 'user', content: 'earlier\n[图片]' },
    { role: 'assistant', content: 'seen' },
    { role: 'user', content: '[图片]' },
  ])
  expect(() =>
    (Reflect.get(compatible, 'openAIChatGPT') as (options: Options) => ModelProvider)({
      model: 'available',
      accessToken: async () => 'mock-token',
      vision: 'yes' as never,
    }),
  ).toThrow('INVALID_CONFIG')
})
