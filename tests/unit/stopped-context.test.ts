import { expect, test, vi } from 'vitest'
import {
  ToolFailure,
  createContextArchive,
  createFridaySession,
  type Body,
  type ChatInput,
  type ModelEvent,
  type ModelProvider,
  type ToolProvider,
} from '@friday/agent'

const scope = { tenant: 'local', workspace: 'w', principal: 'p', session: 's', run: 'r' }
const limits = {
  context: 10000,
  tokens: 100_000,
  reserve: 100,
  steps: 100,
  timeoutRetries: 0,
  responseRetries: 0,
}
const base = { scope, grants: ['data.read'], limits }

function completed(text: string, usage = 1): ModelEvent {
  return { type: 'completed', usage, reply: { kind: 'text', text } }
}

function scripted(
  ...steps: ((input: ChatInput, signal: AbortSignal) => AsyncIterable<ModelEvent>)[]
) {
  const inputs: ChatInput[] = []
  const provider: ModelProvider = {
    async *generate(input, { signal }) {
      inputs.push(structuredClone(input))
      const step = steps[inputs.length - 1]
      if (!step) throw Error('EXHAUSTED')
      yield* step(input, signal)
    },
  }
  return { provider, inputs }
}
const answer = (text: string) =>
  async function* (): AsyncIterable<ModelEvent> {
    yield completed(text)
  }

test('a failed model stream keeps the user message, partial output and failure note', async () => {
  const m = scripted(
    async function* () {
      yield { type: 'text.delta', text: 'half written answer' }
      yield { type: 'error', code: 'http_500', retryable: false }
    },
    answer('next answer'),
    answer('last answer'),
  )
  const session = createFridaySession({ ...base, provider: m.provider })
  expect(await session.send('first question')).toMatchObject({
    status: 'failed',
    output: 'http_500',
  })
  expect((await session.send('second question')).status).toBe('completed')
  expect(m.inputs[1]!.previous).toHaveLength(1)
  const stopped = m.inputs[1]!.previous![0]!
  expect(stopped.user).toBe('first question')
  expect(stopped.assistant).toContain('half written answer')
  expect(stopped.assistant).toMatch(/^\[Note from the host/)
  expect(stopped.assistant).toMatch(/unavailable|failed|stopped/i)
  await session.send('third question')
  expect(m.inputs[2]!.previous).toEqual([
    stopped,
    { user: 'second question', assistant: 'next answer' },
  ])
  expect(m.inputs[2]!.previous!.filter((turn) => turn.user === 'first question')).toHaveLength(1)
})

test('a user-aborted stream keeps partial output and a cancellation note', async () => {
  let reached!: () => void
  const streaming = new Promise<void>((resolve) => {
    reached = resolve
  })
  const m = scripted(
    async function* (_, signal) {
      yield { type: 'text.delta', text: 'started answer' }
      reached()
      await new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
      })
    },
    answer('after abort'),
    answer('again'),
  )
  const session = createFridaySession({ ...base, provider: m.provider })
  const abort = new AbortController()
  const pending = session.send('interrupt me', undefined, undefined, abort.signal)
  await streaming
  abort.abort()
  expect(await pending).toMatchObject({ status: 'cancelled' })
  expect((await session.send('continue')).status).toBe('completed')
  expect(m.inputs[1]!.previous).toHaveLength(1)
  const stopped = m.inputs[1]!.previous![0]!
  expect(stopped.user).toBe('interrupt me')
  expect(stopped.assistant).toContain('started answer')
  expect(stopped.assistant).toMatch(/^\[Note from the host/)
  expect(stopped.assistant).toContain('cancelled')
  await session.send('more')
  expect(m.inputs[2]!.previous).toEqual([stopped, { user: 'continue', assistant: 'after abort' }])
})

test('a cancelled tool call leaves its user message and cancellation note, never a fake result', async () => {
  let reached!: () => void
  const running = new Promise<void>((resolve) => {
    reached = resolve
  })
  const slow: ToolProvider = {
    name: 'slow',
    version: '1',
    tools: [
      {
        name: 'data.read',
        fields: ['key'],
        write: false,
        approval: false,
        async execute(_, { signal }) {
          reached()
          await new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
          })
          return 'unreachable'
        },
      },
    ],
  }
  const m = scripted(async function* () {
    yield {
      type: 'completed',
      usage: 1,
      reply: { kind: 'tool', action: { name: 'data.read', args: { key: 'k' } } },
    }
  }, answer('after cancel'))
  const session = createFridaySession({ ...base, provider: m.provider, toolProviders: [slow] })
  const abort = new AbortController()
  const pending = session.send('read slowly', undefined, undefined, abort.signal)
  await running
  abort.abort()
  const state = await pending
  expect(state.status).toBe('cancelled')
  expect(state.history).toEqual([])
  await session.send('continue')
  const stopped = m.inputs[1]!.previous![0]!
  expect(stopped.user).toBe('read slowly')
  expect(stopped.assistant).toMatch(/^\[Note from the host/)
  expect(stopped.assistant).not.toContain('unreachable')
  expect(m.inputs[1]!.history).toEqual([])
})

test('a cancelled write keeps its reconciled result once in the next turn', async () => {
  let started!: () => void
  const running = new Promise<void>((resolve) => {
    started = resolve
  })
  const body: Body = {
    id: 'one',
    async capabilities() {
      return ['job']
    },
    async *execute(_request, signal) {
      started()
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
    },
    async cancel() {},
    async inspect(executionId) {
      return { executionId, status: 'completed', result: 'saved' }
    },
  }
  const m = scripted(
    async function* () {
      yield {
        type: 'completed',
        usage: 1,
        reply: { kind: 'tool', action: { name: 'job', args: {} } },
      }
    },
    answer('continued'),
  )
  const session = createFridaySession({
    ...base,
    provider: m.provider,
    body,
    grants: ['job'],
    tools: [{ name: 'job', fields: [], write: true, approval: true }],
  })
  const abort = new AbortController()
  const pending = session.send('save', async () => true, undefined, abort.signal)
  await running
  abort.abort()
  expect((await pending).status).toBe('needs_reconciliation')
  await expect(session.send('blocked')).rejects.toThrow('NEEDS_RECONCILIATION')
  const reconciled = await session.reconcileBody()
  expect(reconciled).toMatchObject({ status: 'cancelled', history: [{ result: 'saved' }] })
  await session.send('continue')
  expect(m.inputs[1]!.previous).toHaveLength(1)
  const stopped = m.inputs[1]!.previous![0]!
  expect(stopped.user).toBe('save')
  expect(stopped.assistant).toMatch(/^\[Note from the host/)
  expect(stopped.assistant).toContain('cancelled')
  expect(stopped.assistant).toContain('job')
  expect(stopped.assistant).toContain('saved')
})

test('a failed tool observation is carried into a later stopped turn', async () => {
  const failing: ToolProvider = {
    name: 'failing',
    version: '1',
    tools: [
      {
        name: 'data.read',
        fields: ['key'],
        write: false,
        approval: false,
        execute() {
          throw new ToolFailure('UNAVAILABLE')
        },
      },
    ],
  }
  const m = scripted(
    async function* () {
      yield {
        type: 'completed',
        usage: 1,
        reply: { kind: 'tool', action: { name: 'data.read', args: { key: 'secret-key' } } },
      }
    },
    async function* () {
      yield { type: 'text.delta', text: 'after failed tool' }
      yield { type: 'error', code: 'http_400', retryable: false }
    },
    answer('next'),
  )
  const session = createFridaySession({ ...base, provider: m.provider, toolProviders: [failing] })
  const failed = await session.send('read it')
  expect(failed.status).toBe('failed')
  expect(failed.history[0]).toMatchObject({ failed: true })
  await session.send('continue')
  const stopped = m.inputs[2]!.previous![0]!
  expect(stopped.user).toBe('read it')
  expect(stopped.assistant).toContain('after failed tool')
  expect(stopped.assistant).toContain('data.read')
  expect(stopped.assistant).toContain('UNAVAILABLE')
  expect(m.inputs[2]!.history).toEqual([])
})

test.each([
  ['http_400', /rejected|failed|stopped/i],
  ['http_500', /unavailable|failed|stopped/i],
  ['timeout', /timed out|timeout|failed|stopped/i],
  ['invalid_response', /unreadable|invalid|failed|stopped/i],
  ['transport_error', /reach|transport|failed|stopped/i],
  ['provider_error', /failed|stopped/i],
] as const)('a %s model failure keeps the stopped turn', async (code, reason) => {
  const m = scripted(async function* () {
    yield { type: 'text.delta', text: 'partial ' + code }
    yield { type: 'error', code, retryable: false }
  }, answer('ok'))
  const session = createFridaySession({ ...base, provider: m.provider })
  expect((await session.send('failed turn')).output).toBe(code)
  await session.send('next turn')
  const stopped = m.inputs[1]!.previous![0]!
  expect(stopped.user).toBe('failed turn')
  expect(stopped.assistant).toContain('partial ' + code)
  expect(stopped.assistant).toMatch(/^\[Note from the host/)
  expect(stopped.assistant).toMatch(reason)
})

test('an archived stopped turn keeps partial output and committed tools exactly once', async () => {
  const archive = createContextArchive()
  const m = scripted(
    async function* () {
      yield {
        type: 'completed',
        usage: 1,
        reply: { kind: 'tool', action: { name: 'data.read', args: { key: 'k' } } },
      }
    },
    async function* () {
      yield { type: 'text.delta', text: 'partial after tool' }
      yield { type: 'error', code: 'timeout', retryable: false }
    },
    answer('continued'),
    answer('last'),
  )
  const reader: ToolProvider = {
    name: 'reader',
    version: '1',
    tools: [
      {
        name: 'data.read',
        fields: ['key'],
        write: false,
        approval: false,
        execute: ({ key }) => 'value:' + key,
      },
    ],
  }
  const session = createFridaySession({
    ...base,
    provider: m.provider,
    toolProviders: [reader],
    archive,
  })
  expect((await session.send('use tool')).status).toBe('failed')
  const messages = archive.messages(1, 99)
  expect(messages.map((message) => message.role)).toEqual(['user', 'tool', 'assistant'])
  expect(messages[1]!.content).toContain('data.read')
  expect(messages[1]!.content).toContain('value:k')
  const stopped = messages[2]!.content
  expect(stopped).toContain('partial after tool')
  expect(stopped).toMatch(/^\[Note from the host/)
  expect(stopped).toMatch(/timeout|time limit|failed|stopped/i)
  await session.send('continue')
  expect(m.inputs[2]!.previous).toEqual([{ user: 'use tool', assistant: stopped }])
  await session.send('more')
  expect(m.inputs[3]!.previous).toEqual([
    { user: 'use tool', assistant: stopped },
    { user: 'continue', assistant: 'continued' },
  ])
  expect(archive.messages(1, 99).filter((message) => message.role === 'assistant')).toHaveLength(3)
  expect(archive.messages(1, 99).filter((message) => message.role === 'user')).toHaveLength(3)
})

function sse(chunks: string[], close = true) {
  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
        if (close) controller.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  )
}
function streamed(frame: object) {
  return 'data: ' + JSON.stringify(frame) + '\n\n'
}

test('a half streamed tool call is not committed and its turn stays in the next request', async () => {
  const requests: unknown[] = []
  const transport = vi.fn<typeof fetch>(async (_, init) => {
    requests.push(JSON.parse(String(init?.body)))
    if (requests.length === 1)
      return sse([
        streamed({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'half-call',
                    type: 'function',
                    function: { name: 'data_read', arguments: '{"key":"k' },
                  },
                ],
              },
            },
          ],
        }),
      ])
    return sse([
      streamed({ choices: [{ delta: { content: 'recovered' }, finish_reason: 'stop' }] }),
      'data: [DONE]\n\n',
    ])
  })
  const session = createFridaySession({
    baseURL: 'https://example.test/v1',
    apiKey: 'test-key',
    model: 'test-model',
    stream: true,
    transport,
    scope,
    grants: ['data.read'],
    limits: { ...limits, timeoutRetries: 0, responseRetries: 0 },
  })
  const failed = await session.send('first')
  expect(failed).toMatchObject({ status: 'failed', output: 'invalid_response', history: [] })
  expect(await session.send('second')).toMatchObject({ status: 'completed', output: 'recovered' })
  const messages = (requests[1] as { messages: { role: string; content: string }[] }).messages
  expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
  expect(messages[0]!.content).toBe('first')
  expect(messages[1]!.content).toContain('Note from the host')
  expect(messages[1]!.content).not.toContain('half-call')
  expect(messages[1]!).not.toHaveProperty('tool_calls')
  expect(messages[2]!.content).toBe('second')
})

test('a timed-out partial stream keeps what was streamed for the next wire request', async () => {
  const requests: unknown[] = []
  let calls = 0
  const transport = vi.fn<typeof fetch>(async (_, init) => {
    requests.push(JSON.parse(String(init?.body)))
    calls++
    if (calls === 1)
      return sse(
        [
          streamed({
            choices: [{ delta: { content: 'streamed before timeout' }, finish_reason: null }],
          }),
        ],
        false,
      )
    return sse([
      streamed({ choices: [{ delta: { content: 'next' }, finish_reason: 'stop' }] }),
      'data: [DONE]\n\n',
    ])
  })
  const session = createFridaySession({
    baseURL: 'https://example.test/v1',
    apiKey: 'test-key',
    model: 'test-model',
    stream: true,
    timeoutMs: 20,
    transport,
    scope,
    limits: { ...limits, timeoutRetries: 0, responseRetries: 0 },
  })
  expect(await session.send('slow turn')).toMatchObject({ status: 'failed', output: 'timeout' })
  expect(await session.send('next turn')).toMatchObject({ status: 'completed', output: 'next' })
  const messages = (requests[1] as { messages: { role: string; content: string }[] }).messages
  expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
  expect(messages[1]!.content).toContain('streamed before timeout')
  expect(messages[1]!.content).toMatch(/^\[Note from the host/)
  expect(messages[1]!.content).toMatch(/timed out|time limit|timeout/i)
  expect(messages[2]!.content).toBe('next turn')
})

test('a transport failure and an HTTP failure keep their turns for the next wire request', async () => {
  const requests: unknown[] = []
  let calls = 0
  const transport = vi.fn<typeof fetch>(async (_, init) => {
    requests.push(JSON.parse(String(init?.body)))
    calls++
    if (calls === 1) throw Error('network down')
    if (calls === 2) return new Response(null, { status: 400, statusText: 'Bad Request' })
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'done' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    })
  })
  const session = createFridaySession({
    baseURL: 'https://example.test/v1',
    apiKey: 'test-key',
    model: 'test-model',
    transport,
    scope,
    limits: { ...limits, timeoutRetries: 0, responseRetries: 0 },
  })
  expect((await session.send('network turn')).output).toBe('transport_error')
  expect((await session.send('http turn')).output).toBe('http_400')
  expect((await session.send('ok turn')).output).toBe('done')
  const messages = (requests[2] as { messages: { role: string; content: string }[] }).messages
  expect(messages).toEqual([
    { role: 'user', content: 'network turn' },
    { role: 'assistant', content: expect.stringMatching(/^\[Note from the host/) },
    { role: 'user', content: 'http turn' },
    { role: 'assistant', content: expect.stringMatching(/^\[Note from the host/) },
    { role: 'user', content: 'ok turn' },
  ])
  expect(JSON.stringify(messages)).toContain('network turn')
  expect(JSON.stringify(messages)).toContain('http turn')
  expect(JSON.stringify(messages)).toContain('reach')
  expect(JSON.stringify(messages)).toContain('rejected')
})

test('a stopped turn keeps attached images and existing previous turns in order', async () => {
  const image = { mime: 'image/png' as const, data: 'iVBORw0KGgo=' }
  const m = scripted(async function* () {
    yield { type: 'text.delta', text: 'saw image' }
    yield { type: 'error', code: 'provider_error', retryable: false }
  }, answer('done'))
  const previous = [{ user: 'older', assistant: 'earlier' }]
  const session = createFridaySession({ ...base, provider: m.provider, previous })
  await session.send('look', undefined, [image])
  await session.send('next')
  expect(m.inputs[1]!.previous).toEqual([
    { user: 'older', assistant: 'earlier' },
    {
      user: 'look',
      assistant: expect.stringContaining('saw image'),
      images: [image],
    },
  ])
})
