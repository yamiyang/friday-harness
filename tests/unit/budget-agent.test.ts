import { MockBody } from '@friday/testkit'
import { expect, onTestFinished, test, vi } from 'vitest'
import {
  createFriday,
  createFridaySession,
  type AgentEvent,
  type ChatInput,
  type ModelProvider,
} from '@friday/agent'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function toolCall(name: string, args: Record<string, string>, usage = 1) {
  return {
    type: 'completed' as const,
    usage,
    reply: { kind: 'tool' as const, action: { name, args } },
  }
}

function textReply(text = 'done', usage = 1) {
  return { type: 'completed' as const, usage, reply: { kind: 'text' as const, text } }
}

const options = {
  provider: {
    async *generate() {
      yield textReply('ok')
    },
  } satisfies ModelProvider,
  providerId: 'test@1',
}

test('step budget reminder enters model input and events without changing the answer', async () => {
  const inputs: ChatInput[] = []
  const events: AgentEvent[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      yield inputs.length <= 4
        ? toolCall('fs.read', { path: 'VERSION' })
        : textReply('final answer')
    },
  }
  const app = createFriday({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    prompt: {},
    budget: { steps: 5, thresholds: [0.8] },
    onEvent: (event) => events.push(event),
  })
  const result = await app.run('hello')
  expect(result).toMatchObject({ status: 'completed', output: 'final answer' })
  expect(inputs).toHaveLength(5)
  expect(inputs[0]!.system).not.toContain('Budget reminder')
  expect(inputs[3]!.system).toContain('Budget reminder: 4 of 5 steps used (80%), 1 remaining.')
  expect(inputs[4]!.system).not.toContain('Budget reminder')
  const systems = events.filter((event) => event.type === 'system')
  expect(systems).toHaveLength(1)
  expect(systems[0]).toEqual({
    type: 'system',
    text: expect.stringContaining('4 of 5 steps used (80%)'),
  })
  expect(result.output).not.toContain('Budget reminder')
  expect(JSON.stringify(result.history)).not.toContain('Budget reminder')
})

test('default thresholds remind once each and a display failure cannot stop the turn', async () => {
  const inputs: ChatInput[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      yield inputs.length <= 4 ? toolCall('fs.read', { path: 'VERSION' }) : textReply('done')
    },
  }
  const app = createFriday({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    budget: { steps: 5 },
    onEvent(event) {
      if (event.type === 'system') throw Error('display failed')
    },
  })
  const result = await app.run('hello')
  expect(result).toMatchObject({ status: 'completed', output: 'done' })
  expect(inputs[3]!.system).toContain('4 of 5 steps used (80%)')
  expect(inputs[4]!.system).toContain('5 of 5 steps used (100%)')
})

test('token budget reminds at each threshold and stops only when exhausted', async () => {
  const inputs: ChatInput[] = []
  const events: AgentEvent[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      yield toolCall('fs.read', { path: 'VERSION' })
    },
  }
  const app = createFriday({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    limits: { reserve: 4 },
    budget: { steps: 100, tokens: 8, thresholds: [0.8, 0.9] },
    onEvent: (event) => events.push(event),
  })
  const result = await app.run('loop')
  expect(result).toMatchObject({ status: 'failed', output: 'budget_exhausted', step: 5, used: 5 })
  expect(inputs).toHaveLength(5)
  expect(inputs[2]!.system).not.toContain('Budget reminder')
  expect(inputs[3]!.system).toContain('7 of 8 tokens used or reserved (88%), 1 remaining.')
  expect(inputs[4]!.system).toContain('8 of 8 tokens used or reserved (100%), 0 remaining.')
  expect(events.filter((event) => event.type === 'system')).toHaveLength(2)
  expect(result.output).not.toContain('Budget reminder')
})

test('step exhaustion still stops after reminders', async () => {
  const events: AgentEvent[] = []
  const provider: ModelProvider = {
    async *generate() {
      yield toolCall('fs.read', { path: 'VERSION' })
    },
  }
  const app = createFriday({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    budget: { steps: 2, thresholds: [0.5] },
    onEvent: (event) => events.push(event),
  })
  const result = await app.run('loop')
  expect(result).toMatchObject({ status: 'failed', output: 'step_limit_reached', step: 2 })
  expect(events.filter((event) => event.type === 'system')).toHaveLength(1)
})

test('time budget reminds before the next request and stops at exhaustion', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const start = Date.now()
  const inputs: ChatInput[] = []
  const events: AgentEvent[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      if (inputs.length === 1) {
        vi.setSystemTime(start + 850)
        yield toolCall('fs.read', { path: 'VERSION' })
      } else yield textReply('finished in time')
    },
  }
  const app = createFriday({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    budget: { timeMs: 1000, thresholds: [0.8] },
    onEvent: (event) => events.push(event),
  })
  const result = await app.run('hello')
  expect(result).toMatchObject({ status: 'completed', output: 'finished in time' })
  expect(inputs[1]!.system).toContain('Budget reminder: 0.8 of 1.0 seconds used (85%)')
  expect(events.filter((event) => event.type === 'system')).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)

  const started = deferred()
  const hanging: ModelProvider = {
    async *generate(_input, { signal }) {
      started.resolve()
      await new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
      )
    },
  }
  const timeoutEvents: AgentEvent[] = []
  const timed = createFriday({
    provider: hanging,
    providerId: 'test@1',
    budget: { timeMs: 1000, thresholds: [0.8] },
    onEvent: (event) => timeoutEvents.push(event),
  })
  const pending = timed.run('wait')
  await started.promise
  await vi.advanceTimersByTimeAsync(1000)
  expect((await pending).status).toBe('cancelled')
  expect(timeoutEvents.at(-1)).toEqual({ type: 'error', code: 'turn_timeout', retryable: false })
})

test('budget maps limits and rejects invalid or conflicting configuration', async () => {
  for (const budget of [{ steps: -1 }, { tokens: 1.5 }, { timeMs: 0 }, { thresholds: [] }])
    expect(() => createFriday({ ...options, budget })).toThrow('INVALID_BUDGET')
  expect(() => createFriday({ ...options, budget: { steps: 5 }, limits: { steps: 4 } })).toThrow(
    'AMBIGUOUS_BUDGET',
  )
  expect(() =>
    createFriday({ ...options, budget: { tokens: 20 }, limits: { tokens: 30 } }),
  ).toThrow('AMBIGUOUS_BUDGET')
  expect(() => createFriday({ ...options, budget: { timeMs: 1000 }, turnTimeoutMs: 2000 })).toThrow(
    'AMBIGUOUS_BUDGET',
  )
  expect(() =>
    createFriday({
      ...options,
      budget: { steps: 5, tokens: 20, timeMs: 5000 },
      limits: { steps: 5, tokens: 20, reserve: 4 },
      turnTimeoutMs: 5000,
    }),
  ).not.toThrow()

  const inputs: ChatInput[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      yield inputs.length === 1 ? toolCall('fs.read', { path: 'VERSION' }) : textReply('ok')
    },
  }
  const app = createFriday({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    limits: { reserve: 4 },
    budget: { steps: 2, tokens: 20, thresholds: [0.5] },
  })
  const result = await app.run('hello')
  expect(result).toMatchObject({ status: 'completed', output: 'ok' })
  expect(result.limits).toMatchObject({ steps: 2, tokens: 20 })
  expect(inputs[0]!.system).toContain('1 of 2 steps used (50%)')
})

test('each session turn starts a fresh budget and reminders stay out of later turns', async () => {
  const inputs: ChatInput[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(structuredClone(input))
      yield inputs.length % 2 === 1 ? toolCall('fs.read', { path: 'VERSION' }) : textReply('done')
    },
  }
  const session = createFridaySession({
    provider,
    providerId: 'test@1',
    grants: ['fs.read'],
    body: new MockBody({ VERSION: '1' }),
    budget: { steps: 2, thresholds: [0.5] },
  })
  expect((await session.send('first')).output).toBe('done')
  expect((await session.send('second')).output).toBe('done')
  expect(inputs).toHaveLength(4)
  expect(inputs[0]!.system).toContain('1 of 2 steps used (50%)')
  expect(inputs[1]!.system).not.toContain('Budget reminder')
  expect(inputs[2]!.system).toContain('1 of 2 steps used (50%)')
  expect(JSON.stringify(inputs[2]!.previous)).not.toContain('Budget reminder')
})

test('a session turn accepts an abort signal and aborts reviews with it', async () => {
  const started = deferred()
  let calls = 0
  const provider: ModelProvider = {
    async *generate(_input, { signal }) {
      if (++calls > 1) {
        yield textReply('again')
        return
      }
      started.resolve()
      await new Promise<void>((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
      )
    },
  }
  const session = createFridaySession({ provider, providerId: 'test@1' })
  const controller = new AbortController()
  const pending = session.send('cancel me', undefined, undefined, controller.signal)
  await started.promise
  controller.abort()
  expect((await pending).status).toBe('cancelled')
  expect((await session.send('again')).status).toBe('completed')

  const pre = new AbortController()
  pre.abort()
  let called = 0
  const preSession = createFridaySession({
    provider: {
      async *generate() {
        called++
        yield textReply('unused')
      },
    },
    providerId: 'test@1',
  })
  expect((await preSession.send('never', undefined, undefined, pre.signal)).status).toBe(
    'cancelled',
  )
  expect(called).toBe(0)

  const writeProvider: ModelProvider = {
    async *generate() {
      yield toolCall('fs.write', { path: 'x', content: 'y' })
    },
  }
  const writeSession = createFridaySession({
    provider: writeProvider,
    providerId: 'test@1',
    body: new MockBody(),
    grants: ['fs.write'],
  })
  const reviewController = new AbortController()
  const reviewStarted = deferred<AbortSignal>()
  const reviewPending = writeSession.send(
    'write',
    (_action, signal) => {
      reviewStarted.resolve(signal)
      return new Promise<boolean>(() => {})
    },
    undefined,
    reviewController.signal,
  )
  const reviewSignal = await reviewStarted.promise
  reviewController.abort()
  expect((await reviewPending).status).toBe('cancelled')
  expect(reviewSignal.aborted).toBe(true)
})
