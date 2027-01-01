import { test, expect } from 'vitest'
import type { Command, Action, State, Fact } from '@friday/protocol'
import { initial, decide, evolve } from '@friday/kernel'
const write = { name: 'fs.write', args: { path: 'x', content: 'ok' } }
const read = { name: 'fs.read', args: { path: 'x' } }
const claim = { type: 'claim' } as const
const pause = { type: 'pause' } as const
const cancel = { type: 'cancel' } as const
const advance = (s: State, c: Command) => evolve(s, decide(s, c))
const limits = { steps: 2, tokens: 8, reserve: 4, context: 100, retries: 1 }
const begin = () =>
  advance(initial(), {
    type: 'start',
    user: 'go',
    manifest: {
      skills: [],
      versions: {},
      digest: '1',
      tools: [
        { name: read.name, fields: ['path'], approval: false, write: false },
        { name: write.name, fields: ['path', 'content'], approval: true, write: true },
      ],
    },
    limits,
  })
const propose = (action: Action, state = advance(begin(), claim)) =>
  advance(state, {
    type: 'result',
    id: 'model-1',
    attempt: 1,
    reply: { kind: 'tool', action },
    usage: 2,
  })
const approve = { type: 'approve', id: 'tool-1', action: write } as const
const observed = { type: 'observed', id: 'tool-1', attempt: 1, result: 'done' } as const
test('bind approval and charge the model before starting a tool', () => {
  const wait = propose(write)
  expect(wait).toMatchObject({ approval: write, used: 2, reserved: 0, pending: null })
  expect(() => decide(wait, { ...approve, action: read })).toThrow('INVALID_STATE')
  expect(() => decide(wait, { ...approve, id: 'other' })).toThrow('INVALID_STATE')
  expect(advance(wait, { ...approve, type: 'deny' }).output).toBe('denied')
  const ready = advance(wait, approve)
  expect(ready.pending).toMatchObject({ kind: 'tool', write: true, action: write })
  expect(() => decide(ready, approve)).toThrow('INVALID_STATE')
  const claimed = advance(ready, claim)
  const next = advance(claimed, observed)
  expect(next).toMatchObject({
    step: 2,
    used: 2,
    reserved: 4,
    history: [{ action: write, result: 'done' }],
  })
  expect(() => decide(next, observed)).toThrow('STALE')
  expect(advance(claimed, { ...observed, type: 'error', reason: 'lost' }).status).toBe(
    'needs_reconciliation',
  )
})
test('invalid or unknown tool calls return an error observation and continue', () => {
  expect(propose(read).pending).toMatchObject({ write: false })
  for (const [action, code] of [
    [{ ...read, name: 'nope' }, 'UNKNOWN_TOOL'],
    [{ ...read, args: [] }, 'INVALID_ARGUMENTS'],
    [{ ...read, args: 7 }, 'INVALID_ARGUMENTS'],
    [{ ...read, args: null }, 'INVALID_ARGUMENTS'],
    [{ ...read, args: { path: 'x' }, invalid: true }, 'INVALID_ARGUMENTS'],
    [{ args: { path: 'x' } }, 'UNKNOWN_TOOL'],
    [[], 'UNKNOWN_TOOL'],
    [null, 'UNKNOWN_TOOL'],
  ] as const) {
    const state = propose(action as unknown as Action)
    expect(state).toMatchObject({ status: 'running', step: 2, used: 2, approval: null })
    expect(state.pending).toMatchObject({ kind: 'model', started: false })
    expect(state.history).toHaveLength(1)
    expect(state.history[0]?.failed).toBe(true)
    expect(JSON.parse(state.history[0]!.result).error.code).toBe(code)
  }
  expect(advance(begin(), { type: 'blocked', reason: 'revoked' }).output).toBe('revoked')
})
test('invalid argument containers and provider call ids are normalized before history', () => {
  const array = propose({ ...read, args: ['x'] } as unknown as Action)
  expect(array.history[0]!.action.args).toEqual({})
  const mixed = propose({ ...read, args: { path: 'x', extra: 7 } } as unknown as Action)
  expect(mixed.history[0]!.action.args).toEqual({ path: 'x' })
  const empty = propose({
    ...read,
    args: [],
    providerCallId: '',
  } as unknown as Action)
  expect(empty.history[0]!.action).not.toHaveProperty('providerCallId')
  const number = propose({
    ...read,
    args: [],
    providerCallId: 7,
  } as unknown as Action)
  expect(number.history[0]!.action).not.toHaveProperty('providerCallId')
  const valid = propose({ ...read, providerCallId: 'call-1' })
  expect(valid.pending).toMatchObject({ action: { providerCallId: 'call-1' } })
})
test('pause, resume and cancel at a boundary', () => {
  const paused = advance(begin(), pause)
  expect(paused.status).toBe('paused')
  expect(() => decide(paused, claim)).toThrow('INVALID_STATE')
  expect(advance(paused, { type: 'resume' })).toEqual(begin())
  expect(() => decide(begin(), { type: 'resume' })).toThrow('INVALID_STATE')
  expect(() => decide(paused, pause)).toThrow('INVALID_STATE')
  expect(advance(paused, cancel)).toMatchObject({ status: 'cancelled', pending: null })
  expect(() => decide(advance(paused, cancel), claim)).toThrow('TERMINAL')
  const active = advance(begin(), claim)
  expect(propose(read, advance(active, pause)).status).toBe('paused')
  expect(advance(active, cancel).status).toBe('cancelled')
  expect(advance(advance(propose(read), claim), cancel).status).toBe('cancelled')
  expect(advance(advance(advance(propose(write), approve), claim), cancel).status).toBe(
    'needs_reconciliation',
  )
})
test('wrong port cannot settle an active effect', () => {
  const p = advance(begin(), claim)
  expect(() => decide(p, { ...observed, id: 'model-1' })).toThrow('INVALID_STATE')
  const t = advance(propose(read), claim)
  expect(() =>
    decide(t, {
      type: 'result',
      id: 'tool-1',
      attempt: 1,
      reply: { kind: 'text', text: '' },
      usage: 0,
    }),
  ).toThrow('INVALID_STATE')
  const fact: Fact = decide(t, observed)
  expect(fact.name).toBe('tool_observed')
})
test('preserve a tool outcome when pausing or exhausting budget', () => {
  const active = advance(propose(read), claim)
  expect(advance(advance(active, pause), observed).status).toBe('paused')
  const done = advance({ ...active, limits: { ...limits, steps: 1 } }, observed)
  expect(done.history).toHaveLength(1)
  expect(done.output).toBe('step_limit_reached')
})
test('invalid text and missing model reply are rejected', () => {
  const pending = advance(begin(), claim)
  for (const reply of [null, { kind: 'text', text: 4 }])
    expect(
      advance(pending, {
        type: 'result',
        id: 'model-1',
        attempt: 1,
        usage: 0,
        reply: reply as never,
      }).status,
    ).toBe('failed')
})
test('reconciling a cancelled write can never enqueue another effect', () => {
  const claimed = advance(advance(propose(write), approve), claim)
  const uncertain = advance(claimed, cancel)
  const end = advance(uncertain, { type: 'reconcile', id: 'tool-1', result: 'absent' })
  expect(end).toMatchObject({ status: 'cancelled', pending: null, step: 1 })
  expect(end.history[0]?.result).toBe('absent')
})

test('wrong fields are never executed or approved but count towards the turn', () => {
  for (const args of [{}, { path: 1 }, { extra: 'v' }, { path: 'x', extra: 'y' }]) {
    const state = propose({ ...read, args } as Action)
    expect(state).toMatchObject({ used: 2, step: 2, approval: null, pending: { kind: 'model' } })
    expect(JSON.parse(state.history[0]!.result).error.code).toBe('INVALID_ARGUMENTS')
    expect(Object.values(state.history[0]!.action.args).every((v) => typeof v === 'string')).toBe(
      true,
    )
  }
  const first = advance(begin(), claim)
  const last = propose({ ...write, args: {} }, { ...first, limits: { ...limits, steps: 1 } })
  expect(last).toMatchObject({ used: 2, output: 'step_limit_reached', approval: null, pending: null })
  expect(last.history).toHaveLength(1)
})
