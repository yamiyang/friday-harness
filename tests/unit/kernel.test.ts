import { expect, test } from 'vitest'
import { scopeKey, type Scope, type Manifest } from '@friday/protocol'
import { initial, decide, evolve } from '@friday/kernel'

const who: Scope = { tenant: 't', workspace: 'w', principal: 'p', session: 's', run: 'r' }
test('scope validates each segment and never joins on delimiters', () => {
  expect(scopeKey(who)).toBe('["t","w","p","s","r"]')
  expect(() => scopeKey({ ...who, tenant: '' })).toThrow('INVALID_SCOPE')
})
const manifest: Manifest = { digest: 'd', versions: {}, tools: [], skills: [] }
const begin = {
  type: 'start',
  user: 'hi',
  manifest,
  limits: { steps: 2, tokens: 10, reserve: 4, retries: 1, context: 1000 },
} as const
const queued = () => initial()
const start = () => evolve(queued(), decide(queued(), begin))
test('pure start reserves budget and schedules a logical call', () => {
  const s = Object.freeze(queued())
  const next = evolve(s, decide(s, begin))
  expect(s.status).toBe('queued')
  expect(next).toMatchObject({
    status: 'running',
    step: 1,
    reserved: 4,
    pending: { id: 'model-1', attempt: 1, kind: 'model', started: false },
  })
  expect(() => decide(next, begin)).toThrow('INVALID_STATE')
  expect(() => decide(s, { ...begin, user: ' ' })).toThrow('INVALID_INPUT')
  expect(() => decide(s, { ...begin, limits: { ...begin.limits, retries: -1 } })).toThrow(
    'INVALID_LIMIT',
  )
})
test('match the attempt, charge once, ignore late responses', () => {
  let s = start()
  const reply = {
    type: 'result',
    id: 'model-1',
    attempt: 1,
    reply: { kind: 'text', text: 'ok' },
    usage: 3,
  } as const
  expect(() => decide(s, reply)).toThrow('STALE')
  s = evolve(s, decide(s, { type: 'claim' }))
  expect(() => decide(s, { type: 'claim' })).toThrow('INVALID_STATE')
  expect(() => decide(s, { ...reply, id: 'bad' })).toThrow('STALE')
  expect(() => decide(s, { ...reply, attempt: 2 })).toThrow('STALE')
  const done = evolve(s, decide(s, reply))
  expect(done).toMatchObject({
    status: 'completed',
    output: 'ok',
    used: 3,
    reserved: 0,
    pending: null,
  })
  expect(() => decide(done, reply)).toThrow('TERMINAL')
  for (const usage of [11, 5, -1, 1.2])
    expect(decide(s, { ...reply, usage }).name).toBe('invalid_usage')
})
test('invalid command order and bounds', () => {
  expect(() => decide(initial(), { type: 'claim' })).toThrow('INVALID_STATE')
  expect(decide(initial(), { ...begin, limits: { ...begin.limits, steps: 0 } }).name).toBe(
    'step_limit_reached',
  )
  for (const limits of [{ tokens: 3 }, { reserve: 0 }])
    expect(decide(initial(), { ...begin, limits: { ...begin.limits, ...limits } }).name).toBe(
      'budget_exhausted',
    )
})
test.each([0, 4])('settle exact boundary usage %i with no safety margin', (usage) => {
  const s = advanceBound()
  expect(s.reserved).toBe(4)
  const claimed = evolve(s, decide(s, { type: 'claim' }))
  const result = evolve(
    claimed,
    decide(claimed, {
      type: 'result',
      id: 'model-1',
      attempt: 1,
      usage,
      reply: { kind: 'text', text: 'ok' },
    }),
  )
  expect(result).toMatchObject({ status: 'completed', used: usage })
})
function advanceBound() {
  return evolve(queued(), decide(queued(), { ...begin, limits: { ...begin.limits, tokens: 4 } }))
}

test('retry increments the same pending call once and stops at the configured bound', () => {
  const s = start()
  const claimed = evolve(s, decide(s, { type: 'claim' }))
  const error = { type: 'error', id: 'model-1', attempt: 1, reason: 'transport' } as const
  const retry = evolve(claimed, decide(claimed, error))
  expect(retry.pending).toMatchObject({ id: error.id, started: false, attempt: 2 })
  const last = evolve(retry, decide(retry, { type: 'claim' }))
  expect(evolve(last, decide(last, { ...error, attempt: 2 })).status).toBe('failed')
})

test('invalid responses retry independently of tool retries and honor responseRetries', () => {
  const s = start()
  const claimed = evolve(s, decide(s, { type: 'claim' }))
  const error = {
    type: 'error',
    id: 'model-1',
    attempt: 1,
    reason: 'invalid_response',
  } as const
  const retry = evolve(claimed, decide(claimed, error))
  expect(retry.pending).toMatchObject({ id: error.id, started: false, attempt: 2 })
  const limited = evolve(
    queued(),
    decide(queued(), { ...begin, limits: { ...begin.limits, responseRetries: 0 } }),
  )
  const limitedClaim = evolve(limited, decide(limited, { type: 'claim' }))
  expect(evolve(limitedClaim, decide(limitedClaim, error))).toMatchObject({
    status: 'failed',
    output: 'invalid_response',
  })
  const configured = evolve(
    queued(),
    decide(queued(), { ...begin, limits: { ...begin.limits, responseRetries: 2 } }),
  )
  expect(configured.limits.responseRetries).toBe(2)
  for (const responseRetries of [-1, 1.5, Number.NaN])
    expect(() =>
      decide(queued(), { ...begin, limits: { ...begin.limits, responseRetries } }),
    ).toThrow('INVALID_LIMIT')
})

test('timeout errors retry independently of tool retries and honor timeoutRetries', () => {
  const s = start()
  const claimed = evolve(s, decide(s, { type: 'claim' }))
  for (const reason of ['timeout', 'http_408', 'http_504', 'transport_error'] as const) {
    const error = { type: 'error', id: 'model-1', attempt: 1, reason } as const
    const retry = evolve(claimed, decide(claimed, error))
    expect(retry.pending).toMatchObject({ id: error.id, started: false, attempt: 2 })
  }
  const limited = evolve(
    queued(),
    decide(queued(), { ...begin, limits: { ...begin.limits, timeoutRetries: 0 } }),
  )
  const limitedClaim = evolve(limited, decide(limited, { type: 'claim' }))
  expect(
    evolve(
      limitedClaim,
      decide(limitedClaim, { type: 'error', id: 'model-1', attempt: 1, reason: 'timeout' }),
    ),
  ).toMatchObject({ status: 'failed', output: 'timeout' })
  const configured = evolve(
    queued(),
    decide(queued(), { ...begin, limits: { ...begin.limits, timeoutRetries: 2 } }),
  )
  expect(configured.limits.timeoutRetries).toBe(2)
  for (const timeoutRetries of [-1, 1.5, Number.NaN])
    expect(() =>
      decide(queued(), { ...begin, limits: { ...begin.limits, timeoutRetries } }),
    ).toThrow('INVALID_LIMIT')
})

test('compaction can only spend the unreserved integer balance of a claimed model call', () => {
  const queued = start()
  const spend = (usage: number) => ({ type: 'spend', usage }) as const
  expect(() => decide(queued, spend(1))).toThrow('INVALID_STATE')
  const claimed = evolve(queued, decide(queued, { type: 'claim' }))
  for (const usage of [Number.NaN, -1, 0.1, 7]) {
    expect(() => decide(claimed, spend(usage))).toThrow('INVALID_STATE')
  }
  const full = evolve(claimed, decide(claimed, spend(6)))
  expect(full).toMatchObject({ used: 6, reserved: 4 })
  expect(decide(full, spend(0))).toMatchObject({ changes: { used: 6 } })
  expect(() => decide(full, spend(1))).toThrow('INVALID_STATE')
})
