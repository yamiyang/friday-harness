import { expect, test } from 'vitest'
import { createTurnQueue, type TurnQueueEvent } from '@friday/agent'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

test('validates queue options and job fields', () => {
  for (const concurrency of [0, -1, 1.5, Number.NaN])
    expect(() => createTurnQueue({ concurrency })).toThrow('INVALID_CONCURRENCY')
  expect(() => createTurnQueue({ concurrency: 2 })).not.toThrow()
  expect(() => createTurnQueue({ concurrency: Number.POSITIVE_INFINITY })).not.toThrow()
  const queue = createTurnQueue()
  for (const job of [
    null,
    {},
    { id: '', agent: 'a', run() {} },
    { id: 'x', agent: ' ', run() {} },
    { id: 'x', agent: 'a' },
    { id: 'x', agent: 'a', run: 1 },
    { id: 'x', agent: 'a', priority: 'high', run() {} },
    { id: 'x', agent: 'a', preemptible: 'yes', run() {} },
  ])
    expect(() => queue.enqueue(job as never)).toThrow('INVALID_JOB')
})

test('schedules by priority, keeps FIFO within a priority and reports stats', async () => {
  const gate = deferred()
  const order: string[] = []
  const queue = createTurnQueue({ concurrency: 1, preempt: false })
  const first = queue.enqueue({
    id: 'first',
    agent: 'a',
    run: async () => {
      order.push('first')
      await gate.promise
      return 1
    },
  })
  const low = queue.enqueue({
    id: 'low',
    agent: 'b',
    priority: 'low',
    run: () => {
      order.push('low')
      return 'low'
    },
  })
  const normal = queue.enqueue({
    id: 'normal',
    agent: 'c',
    run: () => {
      order.push('normal')
      return 'normal'
    },
  })
  const urgent = queue.enqueue({
    id: 'urgent',
    agent: 'd',
    priority: 'urgent',
    run: () => {
      order.push('urgent')
      return 'urgent'
    },
  })
  await tick()
  expect(order).toEqual(['first'])
  expect(queue.stats()).toEqual({ pending: 3, running: 1 })
  expect(first.state).toBe('running')
  expect(low.state).toBe('pending')
  gate.resolve()
  expect(await Promise.all([first.result, low.result, normal.result, urgent.result])).toEqual([
    { status: 'completed', value: 1 },
    { status: 'completed', value: 'low' },
    { status: 'completed', value: 'normal' },
    { status: 'completed', value: 'urgent' },
  ])
  expect(order).toEqual(['first', 'urgent', 'normal', 'low'])
  expect(first.state).toBe('completed')
  expect(queue.stats()).toEqual({ pending: 0, running: 0 })
})

test('runs one job per agent and allows different agents concurrently', async () => {
  const gate = deferred()
  const order: string[] = []
  const queue = createTurnQueue()
  const one = queue.enqueue({
    id: 'one',
    agent: 'a',
    run: async () => {
      order.push('one')
      await gate.promise
      return 1
    },
  })
  const two = queue.enqueue({
    id: 'two',
    agent: 'a',
    run: () => {
      order.push('two')
      return 2
    },
  })
  const other = queue.enqueue({
    id: 'other',
    agent: 'b',
    run: () => {
      order.push('other')
      return 3
    },
  })
  await tick()
  expect(order).toEqual(['one', 'other'])
  expect(queue.stats()).toEqual({ pending: 1, running: 1 })
  expect(two.state).toBe('pending')
  gate.resolve()
  expect((await two.result).status).toBe('completed')
  expect(order).toEqual(['one', 'other', 'two'])
  await Promise.all([one.result, other.result])
})

test('duplicate active ids return the same handle and never run twice', async () => {
  const gate = deferred()
  let calls = 0
  const queue = createTurnQueue({ concurrency: 1 })
  const blocker = queue.enqueue({ id: 'blocker', agent: 'a', run: () => gate.promise })
  const job = { id: 'same', agent: 'b', run: () => ++calls }
  const first = queue.enqueue(job)
  const duplicatePending = queue.enqueue(job)
  expect(duplicatePending).toBe(first)
  gate.resolve()
  await blocker.result
  await first.result
  expect(calls).toBe(1)
  const runningGate = deferred()
  const active = queue.enqueue({
    id: 'same',
    agent: 'c',
    run: async () => {
      calls++
      await runningGate.promise
    },
  })
  const duplicateRunning = queue.enqueue({ id: 'same', agent: 'c', run: () => 99 })
  expect(duplicateRunning).toBe(active)
  runningGate.resolve()
  expect((await active.result).status).toBe('completed')
  expect(calls).toBe(2)
  expect(await queue.enqueue({ id: 'same', agent: 'd', run: () => 5 }).result).toEqual({
    status: 'completed',
    value: 5,
  })
  expect(calls).toBe(2)
})

test('preempts low priority, requeues it and lets urgent and normal jobs jump ahead', async () => {
  const order: string[] = []
  let lowAttempts = 0
  const events: TurnQueueEvent[] = []
  const queue = createTurnQueue({ onEvent: (event) => events.push(event) })
  const low = queue.enqueue({
    id: 'low',
    agent: 'a',
    priority: 'low',
    run: (signal) => {
      lowAttempts++
      order.push('low-' + lowAttempts)
      if (lowAttempts === 1)
        return new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
        )
      return 'finished'
    },
  })
  await tick()
  expect(order).toEqual(['low-1'])
  const low2 = queue.enqueue({
    id: 'low2',
    agent: 'a',
    priority: 'low',
    run: () => {
      order.push('low2')
      return 'low2'
    },
  })
  const urgent = queue.enqueue({
    id: 'urgent',
    agent: 'a',
    priority: 'urgent',
    run: () => {
      order.push('urgent')
      return 'urgent'
    },
  })
  const normal = queue.enqueue({
    id: 'normal',
    agent: 'a',
    run: () => {
      order.push('normal')
      return 'normal'
    },
  })
  expect(await Promise.all([low.result, low2.result, normal.result, urgent.result])).toEqual([
    { status: 'completed', value: 'finished' },
    { status: 'completed', value: 'low2' },
    { status: 'completed', value: 'normal' },
    { status: 'completed', value: 'urgent' },
  ])
  expect(order).toEqual(['low-1', 'urgent', 'normal', 'low-2', 'low2'])
  expect(lowAttempts).toBe(2)
  expect(events.map((event) => event.type)).toEqual([
    'enqueued',
    'started',
    'enqueued',
    'enqueued',
    'preempted',
    'enqueued',
    'requeued',
    'started',
    'settled',
    'started',
    'settled',
    'started',
    'settled',
    'started',
    'settled',
  ])
  const preempted = events.find((event) => event.type === 'preempted')
  expect(preempted).toMatchObject({ id: 'low', by: 'urgent', priority: 'low' })
})

test('preemption can be disabled or refused by a non-preemptible job', async () => {
  for (const setup of [
    { options: { preempt: false }, preemptible: true },
    { options: { preempt: true }, preemptible: false },
  ]) {
    const gate = deferred()
    const order: string[] = []
    const queue = createTurnQueue(setup.options)
    const low = queue.enqueue({
      id: 'low',
      agent: 'a',
      priority: 'low',
      preemptible: setup.preemptible,
      run: async () => {
        order.push('low')
        await gate.promise
        return 'low'
      },
    })
    const urgent = queue.enqueue({
      id: 'urgent',
      agent: 'a',
      priority: 'urgent',
      run: () => {
        order.push('urgent')
        return 'urgent'
      },
    })
    await tick()
    expect(order).toEqual(['low'])
    expect(urgent.state).toBe('pending')
    gate.resolve()
    await Promise.all([low.result, urgent.result])
    expect(order).toEqual(['low', 'urgent'])
  }
})

test('a preempted job that completes anyway is not run again', async () => {
  const gate = deferred<string>()
  let calls = 0
  const queue = createTurnQueue()
  const low = queue.enqueue({
    id: 'low',
    agent: 'a',
    priority: 'low',
    run: () => {
      calls++
      return gate.promise
    },
  })
  await tick()
  const urgent = queue.enqueue({
    id: 'urgent',
    agent: 'a',
    priority: 'urgent',
    run: () => 'urgent',
  })
  await tick()
  gate.resolve('done')
  expect(await low.result).toEqual({ status: 'completed', value: 'done' })
  expect((await urgent.result).status).toBe('completed')
  expect(calls).toBe(1)
})

test('preempts across agents when a global concurrency slot is full', async () => {
  const order: string[] = []
  let attempts = 0
  const queue = createTurnQueue({ concurrency: 1 })
  const low = queue.enqueue({
    id: 'low',
    agent: 'a',
    priority: 'low',
    run: (signal) => {
      attempts++
      order.push('low-' + attempts)
      if (attempts === 1)
        return new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
        )
      return 'done'
    },
  })
  await tick()
  const urgent = queue.enqueue({
    id: 'urgent',
    agent: 'b',
    priority: 'urgent',
    run: () => {
      order.push('urgent')
      return 'urgent'
    },
  })
  await Promise.all([low.result, urgent.result])
  expect(order).toEqual(['low-1', 'urgent', 'low-2'])
})

test('skips non-preemptible, already preempted and not-higher-priority victims', async () => {
  const firstGate = deferred()
  const queue = createTurnQueue({ concurrency: 1 })
  const normal = queue.enqueue({
    id: 'normal',
    agent: 'a',
    run: async () => {
      await firstGate.promise
    },
  })
  await tick()
  const urgent = queue.enqueue({
    id: 'urgent',
    agent: 'b',
    priority: 'urgent',
    run: () => 'urgent',
  })
  const anotherUrgent = queue.enqueue({
    id: 'urgent2',
    agent: 'c',
    priority: 'urgent',
    run: () => 'urgent2',
  })
  expect(urgent.state).toBe('pending')
  expect(anotherUrgent.state).toBe('pending')
  firstGate.resolve()
  await Promise.all([normal.result, urgent.result, anotherUrgent.result])
  expect((await anotherUrgent.result).status).toBe('completed')

  const busy = deferred()
  let stopAttempts = 0
  const preempting = createTurnQueue({ concurrency: 1 })
  const low = preempting.enqueue({
    id: 'low',
    agent: 'a',
    priority: 'low',
    run: (signal) => {
      stopAttempts++
      if (stopAttempts === 1)
        return new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
        )
      return 'low'
    },
  })
  await tick()
  const urgentA = preempting.enqueue({
    id: 'urgent-a',
    agent: 'b',
    priority: 'urgent',
    run: async () => {
      await busy.promise
      return 'u1'
    },
  })
  await tick()
  const urgentB = preempting.enqueue({
    id: 'urgent-b',
    agent: 'c',
    priority: 'urgent',
    run: () => 'u2',
  })
  expect(urgentB.state).toBe('pending')
  busy.resolve()
  await Promise.all([low.result, urgentA.result, urgentB.result])
  expect((await low.result).status).toBe('completed')
})

test('cancels pending and running jobs without overlapping their agent slot', async () => {
  const gate = deferred()
  let ran = 0
  const queue = createTurnQueue({ concurrency: 1 })
  const blocker = queue.enqueue({ id: 'blocker', agent: 'a', run: () => gate.promise })
  const pending = queue.enqueue({
    id: 'pending',
    agent: 'b',
    run: () => {
      ran++
      return 'no'
    },
  })
  expect(pending.state).toBe('pending')
  expect(queue.cancel('pending')).toBe(true)
  expect(await pending.result).toEqual({ status: 'cancelled' })
  expect(pending.cancel()).toBe(false)
  expect(queue.cancel('missing')).toBe(false)
  expect(ran).toBe(0)
  gate.resolve()
  await blocker.result

  const runningGate = deferred()
  let aborted = false
  let nextRan = false
  const running = queue.enqueue({
    id: 'running',
    agent: 'a',
    run: (signal) => {
      signal.addEventListener('abort', () => {
        aborted = true
      })
      return runningGate.promise
    },
  })
  await tick()
  const next = queue.enqueue({
    id: 'next',
    agent: 'a',
    run: () => {
      nextRan = true
      return 'next'
    },
  })
  expect(running.state).toBe('running')
  expect(running.cancel()).toBe(true)
  expect(await running.result).toEqual({ status: 'cancelled' })
  expect(running.state).toBe('cancelled')
  expect(aborted).toBe(true)
  expect(running.cancel()).toBe(false)
  await tick()
  expect(nextRan).toBe(false)
  runningGate.resolve()
  expect(await next.result).toEqual({ status: 'completed', value: 'next' })
  expect(nextRan).toBe(true)
  expect(queue.stats()).toEqual({ pending: 0, running: 0 })
})

test('a failed job settles alone and later jobs continue', async () => {
  const queue = createTurnQueue()
  const failed = queue.enqueue({
    id: 'failed',
    agent: 'a',
    run: () => {
      throw Error('boom')
    },
  })
  const after = queue.enqueue({ id: 'after', agent: 'a', run: () => 'ok' })
  const result = await failed.result
  expect(result.status).toBe('failed')
  expect(result.status === 'failed' && (result.error as Error).message).toBe('boom')
  expect(failed.state).toBe('failed')
  expect(await after.result).toEqual({ status: 'completed', value: 'ok' })
})

test('does not preempt non-preemptible or higher-priority running jobs', async () => {
  const gate = deferred()
  const queue = createTurnQueue({ concurrency: 1 })
  const fixed = queue.enqueue({
    id: 'fixed',
    agent: 'a',
    preemptible: false,
    run: async () => {
      await gate.promise
      return 'fixed'
    },
  })
  await tick()
  const waiting = queue.enqueue({
    id: 'waiting',
    agent: 'b',
    priority: 'urgent',
    run: () => 'wait',
  })
  expect(waiting.state).toBe('pending')
  gate.resolve()
  expect((await fixed.result).status).toBe('completed')
  expect((await waiting.result).status).toBe('completed')

  const urgentGate = deferred()
  const second = createTurnQueue({ concurrency: 1 })
  const urgent = second.enqueue({
    id: 'urgent',
    agent: 'a',
    priority: 'urgent',
    run: async () => {
      await urgentGate.promise
      return 'urgent'
    },
  })
  await tick()
  const normal = second.enqueue({ id: 'normal', agent: 'b', run: () => 'normal' })
  expect(normal.state).toBe('pending')
  urgentGate.resolve()
  await Promise.all([urgent.result, normal.result])
  expect((await normal.result).status).toBe('completed')

  const busy = deferred()
  const third = createTurnQueue({ concurrency: 2 })
  const fixedLow = third.enqueue({
    id: 'fixed-low',
    agent: 'a',
    priority: 'low',
    preemptible: false,
    run: async () => {
      await busy.promise
      return 'low'
    },
  })
  await tick()
  const sameAgent = third.enqueue({
    id: 'same-agent',
    agent: 'a',
    priority: 'urgent',
    run: () => 'u',
  })
  expect(sameAgent.state).toBe('pending')
  busy.resolve()
  await Promise.all([fixedLow.result, sameAgent.result])
  expect((await sameAgent.result).status).toBe('completed')
})

test('cancels or preempts a job before its asynchronous run starts', async () => {
  let calls = 0
  const queue = createTurnQueue()
  const cancelled = queue.enqueue({
    id: 'cancelled',
    agent: 'a',
    run: () => {
      calls++
      return 1
    },
  })
  expect(cancelled.cancel()).toBe(true)
  expect(await cancelled.result).toEqual({ status: 'cancelled' })
  await tick()
  expect(calls).toBe(0)
  const low = queue.enqueue({
    id: 'low',
    agent: 'a',
    priority: 'low',
    run: () => {
      calls++
      return 'low'
    },
  })
  const urgent = queue.enqueue({
    id: 'urgent',
    agent: 'a',
    priority: 'urgent',
    run: () => {
      calls++
      return 'urgent'
    },
  })
  expect(await Promise.all([low.result, urgent.result])).toEqual([
    { status: 'completed', value: 'low' },
    { status: 'completed', value: 'urgent' },
  ])
  expect(calls).toBe(2)
})

test('observer failures do not change scheduling', async () => {
  const queue = createTurnQueue({
    onEvent() {
      throw Error('display failed')
    },
  })
  expect(await queue.enqueue({ id: 'one', agent: 'a', run: () => 1 }).result).toEqual({
    status: 'completed',
    value: 1,
  })
})
