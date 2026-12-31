import { test, expect, vi } from 'vitest'
import { asyncCoordinator, journal } from '@friday/runtime'
import { compileContext } from '@friday/harness'
import { MemoryStore } from '@friday/memory'
import type { Body, BodyEvent, BodyRequest } from '@friday/protocol'
const scope = { tenant: 'acme', principal: 'alice', workspace: 'one', session: 's', run: '4' }
const action = { name: 'read', args: { path: 'a' } }
const limits = { steps: 3, tokens: 12, reserve: 4, context: 8192, retries: 1 }
function setup(execute: Body['execute'], write = false) {
  const log = journal(new MemoryStore(), scope)
  const seen: BodyEvent[] = []
  const body: Body = {
    id: 'test@1',
    async capabilities() {
      return ['read']
    },
    execute,
    cancel: vi.fn(async () => {}),
    inspect: vi.fn(async (executionId) => ({ executionId, status: 'unknown' as const })),
  }
  let granted = true
  let calls = 0
  const run = asyncCoordinator(log, {
    body,
    onBodyEvent: (e) => seen.push(e),
    model: {
      async *generate() {
        if (++calls === 1) yield { type: 'completed', usage: 1, reply: { kind: 'tool', action } }
        else yield { type: 'completed', usage: 2, reply: { kind: 'text', text: 'finished' } }
      },
    },
    context: compileContext,
    strategy: (r) => r,
    allowed: () => granted,
  })
  run.start(
    'private prompt',
    {
      digest: 'd',
      versions: { body: body.id },
      skills: [],
      tools: [{ name: 'read', fields: ['path'], write, approval: write }],
    },
    limits,
  )
  return {
    run,
    body,
    seen,
    revoke() {
      granted = false
    },
  }
}
test('a scoped Body gets no prompt and progress cannot become a tool observation', async () => {
  const reqs: BodyRequest[] = []
  const { run, seen } = setup(async function* (request) {
    reqs.push(structuredClone(request))
    const { executionId } = request
    request.action.args.path = 'changed'
    yield { executionId, type: 'progress', message: 'partial' }
    yield { executionId, type: 'completed', result: 'result' }
    yield { executionId, type: 'completed', result: 'duplicate' }
  })
  const state = await run.drain()
  expect(state.history).toEqual([{ action, result: 'result' }])
  const req = reqs[0]!
  expect(req).toMatchObject({
    scope,
    action,
    attempt: 1,
    version: 1,
    bodyId: 'test@1',
    manifestDigest: 'd',
  })
  expect(JSON.stringify(req)).not.toContain('private prompt')
  expect(seen).toEqual([{ executionId: req.executionId, type: 'progress', message: 'partial' }])
  expect(JSON.stringify(run.events())).not.toContain('partial')
  expect(run.replay()).toEqual(state)
})
test('retryable reads retain their operation ID with a distinct attempt ID', async () => {
  const calls: BodyRequest[] = []
  const { run } = setup(async function* (r) {
    calls.push(r)
    if (calls.length === 1) yield { executionId: r.executionId, type: 'failed', retryable: true }
    else yield { executionId: r.executionId, type: 'completed', result: 'yes' }
  })
  expect((await run.drain()).history[0]?.result).toBe('yes')
  expect(calls.map((c) => c.attempt)).toEqual([1, 2])
  expect(calls[0]!.operationId).toBe(calls[1]!.operationId)
  expect(calls[0]!.executionId).not.toBe(calls[1]!.executionId)
})
test.each(['exception', 'empty', 'foreign', 'bad-result', 'bad-progress', 'unknown', 'permanent'])(
  'read failure %s is closed and sanitized',
  async (kind) => {
    const { run } = setup(async function* ({ executionId }) {
      if (kind === 'exception') throw Error('sensitive')
      if (kind === 'empty') return
      if (kind === 'foreign') yield { executionId: 'other', type: 'completed', result: 'sensitive' }
      if (kind === 'bad-result') yield { executionId, type: 'completed', result: 7 } as never
      if (kind === 'bad-progress') yield { executionId, type: 'progress', message: {} } as never
      if (kind === 'unknown') yield { executionId, type: 'oops' } as never
      yield { executionId, type: 'failed', retryable: false }
    })
    const s = await run.drain()
    if (kind === 'foreign')
      expect(s).toMatchObject({ status: 'failed', output: 'body_error', history: [] })
    else {
      expect(s.output).toBe('finished')
      expect(JSON.parse(s.history[0]!.result).error.code).toBe('TOOL_FAILED')
    }
    expect(JSON.stringify(run.events())).not.toContain('sensitive')
  },
)
test('a lost write is answered by its own receipt or reported as unknown, and never repeated', async () => {
  const receipts: Record<string, (id: string) => unknown> = {
    missing: (executionId) => ({ executionId, status: 'unknown' }),
    foreign: () => ({ executionId: 'foreign', status: 'completed', result: 'secret' }),
    malformed: (executionId) => ({ executionId, status: 'completed', result: null }),
    unreachable: () => {
      throw Error('secret')
    },
    exact: (executionId) => ({ executionId, status: 'completed', result: 'verified' }),
  }
  for (const [kind, receipt] of Object.entries(receipts)) {
    const calls: BodyRequest[] = []
    const { run, body } = setup(async function* (r) {
      calls.push(r)
      yield { executionId: r.executionId, type: 'failed', retryable: true }
    }, true)
    const s = await run.drain()
    expect(s.approval).toEqual(action)
    expect(calls).toHaveLength(0)
    body.inspect = (async (id: string) => receipt(id)) as typeof body.inspect
    const { output, history } = await run.approve('tool-1', action)
    expect(output).toBe('finished')
    if (kind === 'exact') expect(history).toEqual([{ action, result: 'verified' }])
    else {
      expect(history[0]!.failed).toBe(true)
      expect(JSON.parse(history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
    }
    expect(JSON.stringify(run.events())).not.toContain('secret')
    expect(calls).toHaveLength(1)
    await expect(run.reconcileBody()).rejects.toThrow('INVALID_STATE')
  }
})
test('pause allows an in-flight result to settle but no new dispatch until resume', async () => {
  const { run } = setup(async function* ({ executionId }) {
    run.pause()
    yield { executionId, type: 'completed', result: 'ok' }
  })
  const s = await run.drain()
  expect(s.status).toBe('paused')
  expect(s.history[0]?.result).toBe('ok')
  expect((await run.resume()).output).toBe('finished')
})
test.each([false, true])(
  'cancel interrupts a non-cooperative body and fences late output, write=%s',
  async (write) => {
    let signal!: AbortSignal
    let execution!: string
    let ready!: () => void, release!: () => void
    const entered = new Promise<void>((r) => {
      ready = r
    })
    const wait = new Promise<void>((r) => {
      release = r
    })
    const { run, body, seen } = setup(async function* ({ executionId }, s) {
      signal = s
      execution = executionId
      ready()
      await wait
      yield { executionId, type: 'progress', message: 'too late' }
      yield { executionId, type: 'completed', result: 'too late' }
    }, write)
    if (write) await run.drain()
    const flight = write ? run.approve('tool-1', action) : run.drain()
    await Promise.race([entered, flight])
    expect(signal?.aborted).toBe(false)
    if (write)
      body.cancel = vi.fn(async () => {
        throw Error('secret')
      })
    run.cancel()
    expect(signal.aborted).toBe(true)
    expect(body.cancel).toHaveBeenCalledWith(execution)
    const settled = await flight
    release()
    await new Promise<void>((r) => setImmediate(r))
    expect(run.replay()).toEqual(settled)
    expect(seen).toEqual([])
    if (write) {
      expect(settled.status).toBe('needs_reconciliation')
      body.inspect = async (executionId) => ({
        executionId,
        status: 'completed',
        result: 'written',
      })
      expect((await run.reconcileBody()).status).toBe('cancelled')
    } else expect(settled.status).toBe('cancelled')
  },
)
test('a body with a different identity cannot receive a previously authorized call', async () => {
  const { body, run } = setup(async function* () {
    throw Error('wrong worker')
  })
  Object.assign(body, { id: 'changed' })
  expect((await run.drain()).output).toBe('body_mismatch')
})
test('a write cancelled midway needs an exact, verified receipt', async () => {
  const { run, body } = setup(async function* () {
    run.cancel()
    throw Error('lost')
  }, true)
  await run.drain()
  body.inspect = vi.fn(body.inspect)
  expect((await run.approve('tool-1', action)).status).toBe('needs_reconciliation')
  expect(body.inspect).not.toHaveBeenCalled()
  body.inspect = async () => {
    throw Error('secret')
  }
  await expect(run.reconcileBody()).rejects.toThrow('UNVERIFIED_BODY_RESULT')
  body.inspect = async (executionId) =>
    ({ executionId, status: 'completed', result: null }) as never
  await expect(run.reconcileBody()).rejects.toThrow('UNVERIFIED_BODY_RESULT')
  body.inspect = async () => ({ executionId: 'foreign', status: 'completed', result: 'no' })
  await expect(run.reconcileBody()).rejects.toThrow('UNVERIFIED_BODY_RESULT')
  expect(run.replay().status).toBe('needs_reconciliation')
  body.inspect = async (executionId) => ({ executionId, status: 'completed', result: 'verified' })
  const end = await run.reconcileBody()
  expect(end).toMatchObject({ status: 'cancelled', history: [{ action, result: 'verified' }] })
  await expect(run.reconcileBody()).rejects.toThrow('INVALID_STATE')
  expect(run.bodyCalls()).toHaveLength(1)
})
test('concurrent receipt inspection cannot settle a running operation', async () => {
  const { run } = setup(async function* ({ executionId }) {
    yield { executionId, type: 'completed', result: 'a' }
  })
  const pending = run.drain()
  await expect(run.reconcileBody()).rejects.toThrow('BUSY')
  expect((await pending).output).toBe('finished')
})
test('a broken adapter cannot undo committed cancellation by throwing synchronously', async () => {
  let ready!: () => void
  const entered = new Promise<void>((resolve) => {
    ready = resolve
  })
  const { run, body } = setup(async function* ({ executionId }) {
    ready()
    yield { executionId, type: 'completed', result: 'late' }
  })
  body.cancel = () => {
    throw Error('offline')
  }
  const flight = run.drain()
  await entered
  expect(run.cancel().status).toBe('cancelled')
  expect((await flight).status).toBe('cancelled')
})
test('withdrawn authorization hides remaining progress from the consumer', async () => {
  const { run, seen, revoke } = setup(async function* ({ executionId }) {
    revoke()
    yield { executionId, type: 'progress', message: 'private' }
    yield { executionId, type: 'completed', result: 'observation' }
  })
  await run.drain()
  expect(seen).toEqual([])
})
test.each([true, false])(
  'cancelling a capability lookup does not strand undispatched work, write=%s',
  async (write) => {
    const { run, body } = setup(async function* () {
      throw Error()
    }, write)
    body.capabilities = async () => {
      run.cancel()
      return ['read']
    }
    if (write) await run.drain()
    const state = await (write ? run.approve('tool-1', action) : run.drain())
    expect(state.status).toBe('cancelled')
    expect(run.bodyCalls()).toEqual([])
    expect(body.cancel).not.toHaveBeenCalled()
  },
)
test.each([false, true])(
  'a receipt from a replaced adapter cannot resolve a write, cancelled=%s',
  async (cancelled) => {
    const { run, body } = setup(async function* () {
      if (cancelled) run.cancel()
      throw Error('lost')
    }, true)
    await run.drain()
    body.inspect = async (executionId) => {
      Object.assign(body, { id: 'replaced' })
      return { executionId, status: 'completed', result: 'forged' }
    }
    await run.approve('tool-1', action)
    if (cancelled) await expect(run.reconcileBody()).rejects.toThrow('UNVERIFIED_BODY_RESULT')
    expect(JSON.stringify(run.replay().history)).not.toContain('forged')
  },
)
test('execution is fenced if the configured Body changes in flight', async () => {
  const { run, body } = setup(async function* ({ executionId }) {
    Object.assign(body, { id: 'replaced' })
    yield { executionId, type: 'completed', result: 'wrong' }
  })
  expect(await run.drain()).toMatchObject({ status: 'failed', history: [] })
})
test('a cancellation from a claim subscriber can prove the write never left the runtime', async () => {
  const { run } = setup(async function* () {
    throw Error('unexpected')
  }, true)
  await run.drain()
  run.subscribe((e) => {
    if (e.fact.name === 'started') run.cancel()
  })
  const end = await run.approve('tool-1', action)
  expect(run.bodyCalls()).toEqual([])
  expect(end.status).toBe('cancelled')
})
test('a model-only coordinator rejects a dispatch even if a caller supplied a tool manifest', async () => {
  const run = asyncCoordinator(journal(new MemoryStore(), scope), {
    model: {
      async *generate() {
        yield { type: 'completed', usage: 1, reply: { kind: 'tool', action } }
      },
    },
    context: compileContext,
    strategy: (r) => r,
    allowed: () => true,
  })
  run.start(
    'read',
    {
      digest: 'd',
      versions: {},
      skills: [],
      tools: [{ name: 'read', fields: ['path'], write: false, approval: false }],
    },
    limits,
  )
  expect((await run.drain()).output).toBe('body_unavailable')
})

test('exhausted read retries produce one observation and return control to the model', async () => {
  const attempts: number[] = []
  const { run } = setup(async function* ({ executionId, attempt }) {
    attempts.push(attempt)
    yield { executionId, type: 'failed', retryable: true }
  })
  const state = await run.drain()
  expect(attempts).toEqual([1, 2])
  expect(state).toMatchObject({ status: 'completed', output: 'finished', used: 3 })
  expect(state.history).toHaveLength(1)
  expect(JSON.parse(state.history[0]!.result)).toMatchObject({
    ok: false,
    error: { code: 'TOOL_FAILED' },
  })
  expect(run.replay()).toEqual(state)
})
test('a write explicitly confirmed not applied becomes a tool result, never an automatic retry', async () => {
  const { run } = setup(async function* ({ executionId }) {
    yield { executionId, type: 'failed', retryable: true, outcome: 'not_applied', code: 'CONFLICT' }
  }, true)
  await run.drain()
  const result = await run.approve('tool-1', action)
  expect(result.output).toBe('finished')
  expect(run.bodyCalls()).toHaveLength(1)
  expect(JSON.parse(result.history[0]!.result).error.code).toBe('CONFLICT')
})
test('unknown failure codes cannot leak upstream text', async () => {
  const { run } = setup(async function* ({ executionId }) {
    yield { executionId, type: 'failed', retryable: false, code: 'provider secret' } as never
  })
  const state = await run.drain()
  expect(state.output).toBe('finished')
  expect(JSON.stringify(run.events())).not.toContain('provider secret')
})

test.each(['missing', 'foreign'])(
  'writes without a trustworthy reply are reported as unknown (%s)',
  async (kind) => {
    const { run } = setup(async function* () {
      if (kind === 'foreign')
        yield { executionId: 'other', type: 'failed', retryable: false, outcome: 'not_applied' }
    }, true)
    await run.drain()
    const result = await run.approve('tool-1', action)
    expect(result.output).toBe('finished')
    expect(JSON.parse(result.history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
    expect(run.bodyCalls()).toHaveLength(1)
  },
)
test('a failing write through a plain port is reported as unknown and never repeated', async () => {
  const execute = vi.fn(() => {
    throw Error('private')
  })
  let calls = 0
  const run = asyncCoordinator(journal(new MemoryStore(), scope), {
    execute,
    model: {
      async *generate() {
        if (++calls === 1) yield { type: 'completed', usage: 1, reply: { kind: 'tool', action } }
        else yield { type: 'completed', usage: 2, reply: { kind: 'text', text: 'finished' } }
      },
    },
    context: compileContext,
    strategy: (r) => r,
    allowed: () => true,
  })
  const tools = [{ name: 'read', fields: ['path'], write: true, approval: false }]
  run.start('go', { digest: 'd', versions: {}, skills: [], tools }, limits)
  const state = await run.drain()
  expect(state.output).toBe('finished')
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
  expect(JSON.stringify(run.events())).not.toContain('private')
  expect(execute).toHaveBeenCalledOnce()
})
