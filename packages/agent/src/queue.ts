/**
 * Priority queue for agent turns and background jobs within one runtime.
 *
 * Jobs are scheduled by priority, one at a time per agent. A higher-priority
 * job can preempt a lower-priority running job for the same agent or when a
 * global concurrency slot is full. A preempted job is aborted and requeued.
 */
export type TurnPriority = 'low' | 'normal' | 'urgent'

export type TurnJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export type TurnJobResult<T = unknown> =
  | { status: 'completed'; value: T }
  | { status: 'failed'; error: unknown }
  | { status: 'cancelled' }

export interface TurnJob<T = unknown> {
  /** Unique among active jobs. Enqueuing a duplicate active id returns its handle. */
  id: string
  /** Agent or lane key. At most one job runs per agent at a time. */
  agent: string
  /** Defaults to `normal`. */
  priority?: TurnPriority
  /** Whether a higher-priority job may abort and requeue this job. Defaults to true. */
  preemptible?: boolean
  /** Runs the job. The signal aborts on cancellation or preemption. */
  run(signal: AbortSignal): T | Promise<T>
}

export interface TurnHandle<T = unknown> {
  readonly id: string
  readonly agent: string
  readonly priority: TurnPriority
  readonly state: TurnJobStatus
  readonly result: Promise<TurnJobResult<T>>
  /** Cancels a pending or running job. Returns false when it already settled. */
  cancel(): boolean
}

export type TurnQueueEvent =
  | {
      type: 'enqueued' | 'requeued' | 'cancelled'
      id: string
      agent: string
      priority: TurnPriority
    }
  | {
      type: 'started'
      id: string
      agent: string
      priority: TurnPriority
      attempt: number
    }
  | {
      type: 'preempted'
      id: string
      agent: string
      priority: TurnPriority
      by: string
    }
  | {
      type: 'settled'
      id: string
      agent: string
      priority: TurnPriority
      status: 'completed' | 'failed'
    }

export interface TurnQueueOptions {
  /** Maximum jobs running across all agents. Defaults to unlimited. */
  concurrency?: number
  /** Allow higher-priority jobs to preempt lower-priority running jobs. Defaults to true. */
  preempt?: boolean
  /** Observes scheduling transitions. Observer failures are ignored. */
  onEvent?: (event: TurnQueueEvent) => void
}

export interface TurnQueue {
  enqueue<T = unknown>(job: TurnJob<T>): TurnHandle<T>
  cancel(id: string): boolean
  stats(): { pending: number; running: number }
}

const rank: Record<TurnPriority, number> = { low: 0, normal: 1, urgent: 2 }

interface Entry {
  id: string
  agent: string
  priority: TurnPriority
  preemptible: boolean
  run: (signal: AbortSignal) => unknown
  seq: number
  state: TurnJobStatus
  attempts: number
  preempted: boolean
  cancelled: boolean
  controller?: AbortController
  resolve: (result: TurnJobResult<unknown>) => void
  handle: TurnHandle<unknown>
}

function compare(a: Entry, b: Entry) {
  return rank[b.priority] - rank[a.priority] || a.seq - b.seq
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function createTurnQueue(options: TurnQueueOptions = {}): TurnQueue {
  const concurrency = options.concurrency ?? Number.POSITIVE_INFINITY
  if (
    concurrency !== Number.POSITIVE_INFINITY &&
    (!Number.isSafeInteger(concurrency) || concurrency < 1)
  )
    throw Error('INVALID_CONCURRENCY')
  const preempt = options.preempt ?? true

  const pending: Entry[] = []
  const running = new Set<Entry>()
  const runningByAgent = new Map<string, Entry>()
  const active = new Map<string, Entry>()
  let seq = 0

  function emit(event: TurnQueueEvent) {
    try {
      options.onEvent?.(event)
    } catch {
      // A display observer cannot change scheduling.
    }
  }

  function schedule() {
    for (;;) {
      const index = pickPending()
      if (index >= 0 && running.size < concurrency) {
        const entry = pending.splice(index, 1)[0]!
        start(entry)
        continue
      }
      const found = findVictim()
      if (!found) return
      const { victim, by } = found
      victim.preempted = true
      victim.controller!.abort()
      emit({
        type: 'preempted',
        id: victim.id,
        agent: victim.agent,
        priority: victim.priority,
        by: by.id,
      })
      return
    }
  }

  function pickPending() {
    let best = -1
    for (let i = 0; i < pending.length; i++) {
      const entry = pending[i]!
      if (runningByAgent.has(entry.agent)) continue
      if (best < 0 || compare(entry, pending[best]!) < 0) best = i
    }
    return best
  }

  function findVictim(): { victim: Entry; by: Entry } | undefined {
    if (!preempt) return undefined
    const candidates = pending.slice().sort(compare)
    for (const p of candidates) {
      const busy = runningByAgent.get(p.agent)
      if (busy && busy.preemptible && !busy.preempted && rank[p.priority] > rank[busy.priority])
        return { victim: busy, by: p }
      if (running.size < concurrency) continue
      for (const r of running) {
        if (!r.preemptible || r.preempted || rank[p.priority] <= rank[r.priority]) continue
        return { victim: r, by: p }
      }
    }
    return undefined
  }

  function start(entry: Entry) {
    entry.state = 'running'
    entry.attempts++
    const controller = new AbortController()
    entry.controller = controller
    running.add(entry)
    runningByAgent.set(entry.agent, entry)
    emit({
      type: 'started',
      id: entry.id,
      agent: entry.agent,
      priority: entry.priority,
      attempt: entry.attempts,
    })
    Promise.resolve()
      .then(() => {
        // A preempt or cancel can arrive before the asynchronous run starts.
        if (entry.cancelled || entry.preempted) throw Error('aborted')
        return entry.run(controller.signal)
      })
      .then(
        (value) => finished(entry, 'completed', value),
        (error) => finished(entry, 'failed', error),
      )
  }

  function finished(entry: Entry, outcome: 'completed' | 'failed', payload: unknown) {
    running.delete(entry)
    runningByAgent.delete(entry.agent)
    entry.controller = undefined
    if (entry.cancelled) {
      schedule()
      return
    }
    if (outcome === 'failed' && entry.preempted) {
      entry.preempted = false
      entry.state = 'pending'
      pending.push(entry)
      emit({ type: 'requeued', id: entry.id, agent: entry.agent, priority: entry.priority })
      schedule()
      return
    }
    entry.preempted = false
    active.delete(entry.id)
    if (outcome === 'completed') {
      entry.state = 'completed'
      emit({
        type: 'settled',
        id: entry.id,
        agent: entry.agent,
        priority: entry.priority,
        status: 'completed',
      })
      entry.resolve({ status: 'completed', value: payload })
    } else {
      entry.state = 'failed'
      emit({
        type: 'settled',
        id: entry.id,
        agent: entry.agent,
        priority: entry.priority,
        status: 'failed',
      })
      entry.resolve({ status: 'failed', error: payload })
    }
    schedule()
  }

  function cancelEntry(entry: Entry) {
    if (entry.state === 'pending') {
      pending.splice(pending.indexOf(entry), 1)
      active.delete(entry.id)
      entry.state = 'cancelled'
      emit({ type: 'cancelled', id: entry.id, agent: entry.agent, priority: entry.priority })
      entry.resolve({ status: 'cancelled' })
      return true
    }
    if (entry.state === 'running') {
      entry.cancelled = true
      entry.state = 'cancelled'
      active.delete(entry.id)
      entry.controller!.abort()
      emit({ type: 'cancelled', id: entry.id, agent: entry.agent, priority: entry.priority })
      entry.resolve({ status: 'cancelled' })
      return true
    }
    return false
  }

  function enqueue<T>(job: TurnJob<T>): TurnHandle<T> {
    if (!job || !validName(job.id) || !validName(job.agent) || typeof job.run !== 'function')
      throw Error('INVALID_JOB')
    const priority = job.priority ?? 'normal'
    if (!Object.hasOwn(rank, priority)) throw Error('INVALID_JOB')
    const preemptible = job.preemptible ?? true
    if (typeof preemptible !== 'boolean') throw Error('INVALID_JOB')
    const existing = active.get(job.id)
    if (existing) return existing.handle as TurnHandle<T>

    let resolve!: (result: TurnJobResult<unknown>) => void
    const result = new Promise<TurnJobResult<unknown>>((done) => {
      resolve = done
    })
    const entry: Entry = {
      id: job.id,
      agent: job.agent,
      priority,
      preemptible,
      run: job.run as (signal: AbortSignal) => unknown,
      seq: ++seq,
      state: 'pending',
      attempts: 0,
      preempted: false,
      cancelled: false,
      resolve,
      handle: undefined as unknown as TurnHandle<unknown>,
    }
    const handle: TurnHandle<T> = {
      id: entry.id,
      agent: entry.agent,
      priority: entry.priority,
      get state() {
        return entry.state
      },
      result: result as Promise<TurnJobResult<T>>,
      cancel: () => cancelEntry(entry),
    }
    entry.handle = handle as TurnHandle<unknown>
    active.set(entry.id, entry)
    pending.push(entry)
    emit({ type: 'enqueued', id: entry.id, agent: entry.agent, priority: entry.priority })
    schedule()
    return handle
  }

  return {
    enqueue,
    cancel(id) {
      const entry = active.get(id)
      return entry ? cancelEntry(entry) : false
    },
    stats: () => ({ pending: pending.length, running: running.size }),
  }
}
