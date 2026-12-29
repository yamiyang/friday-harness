import {
  digest,
  type State,
  scopeKey,
  type Scope,
  type RunEvent,
  type Command,
  type Effect,
  type ModelInput,
  type Response,
} from '@friday/protocol'
import { decide, evolve, initial } from '@friday/kernel'
export interface ModelPort {
  call(input: ModelInput, stream?: (chunk: string) => void): Response
}
export type Log = {
  events: RunEvent[]
  receipts: Map<string, { payload: string; event: RunEvent }>
  outbox: Effect | null
}
export interface Store {
  read(key: string): Log
  commit(key: string, next: Log): void
  time(): number
}
export interface Snapshot {
  version: number
  scope: Scope
  seq: number
  manifest: string
  state: State
  checksum: string
}
export function checkpoint(scope: Scope, events: RunEvent[]): Snapshot {
  if (!events.length) throw Error('EMPTY')
  const state = replay(scope, events)
  return {
    version: 1,
    scope: structuredClone(scope),
    seq: events.length,
    manifest: state.manifest.digest,
    state,
    checksum: digest([events, state]),
  }
}
export function replay(scope: Scope, events: RunEvent[], snapshot?: Snapshot) {
  const offset = snapshot?.seq ?? 0
  if (
    snapshot &&
    (snapshot.version !== 1 ||
      scopeKey(snapshot.scope) !== scopeKey(scope) ||
      offset > events.length ||
      snapshot.manifest !== snapshot.state.manifest.digest ||
      snapshot.checksum !== digest([events.slice(0, offset), snapshot.state]))
  )
    throw Error('SNAPSHOT')
  return events.slice(offset).reduce(
    (state, e, i) => {
      if (e.version !== 1 || scopeKey(e.scope) !== scopeKey(scope) || e.seq !== offset + i + 1)
        throw Error('INVALID_LOG')
      return evolve(state, e.fact)
    },
    structuredClone(snapshot?.state ?? initial()),
  )
}
export function journal(db: Store, identity: Scope, snapshot?: Snapshot) {
  const listeners = new Set<(e: RunEvent) => void>()
  function subscribe(fn: (e: RunEvent) => void) {
    db.read(key)
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const scope = structuredClone(identity)
  const key = scopeKey(scope)
  const history = () => db.read(key).events
  function send(cause: string, c: Command, expected?: number) {
    if (!cause.trim()) throw Error('COMMAND_ID')
    const log = db.read(key)
    const payload = JSON.stringify(c)
    const receipt = log.receipts.get(cause)
    if (receipt) {
      if (payload !== receipt.payload) throw Error('CONFLICT')
      return receipt.event
    }
    const revision = log.events.length
    if (expected !== undefined && revision !== expected) throw Error('REVISION')
    const state = replay(scope, log.events, snapshot)
    const fact = decide(state, c)
    const event: RunEvent = {
      scope: structuredClone(scope),
      version: 1,
      seq: revision + 1,
      id: key + '#' + (revision + 1),
      cause,
      time: db.time(),
      fact,
    }
    log.events.push(event)
    log.receipts.set(cause, { payload, event })
    log.outbox = evolve(state, fact).pending
    db.commit(key, log)
    for (const fn of listeners) fn(structuredClone(event))
    return event
  }
  return {
    subscribe,
    history,
    send,
    state: () => replay(scope, history(), snapshot),
    effect: () => db.read(key).outbox,
  }
}
import type { Limits, Manifest, Action } from '@friday/protocol'
import type { Strategy, compileContext } from '@friday/harness'
export interface Ports {
  strategy: Strategy
  context: typeof compileContext
  onSettled: () => void
  model: ModelPort
  allowed: (name: string) => boolean
  execute: (action: Action) => string
}
export function coordinator(log: ReturnType<typeof journal>, ports: Ports) {
  function recover() {
    const p = log.effect()
    if (p?.started && log.state().status === 'running')
      log.send('lost:' + p.id + '/' + p.attempt, {
        type: 'error',
        id: p.id,
        attempt: p.attempt,
        reason: 'interrupted',
      })
  }
  function tick() {
    const p = log.effect()
    if (!p || p.started || log.state().status !== 'running') return false
    if (p.kind === 'tool' && !ports.allowed(p.action.name)) {
      log.send('block:' + p.id, { type: 'blocked', reason: 'revoked' })
      return false
    }
    const token = p.id + '/' + p.attempt
    log.send('claim:' + token, { type: 'claim' })
    const s = log.state()
    // A subscriber may cancel the run or withdraw a grant on the claim event.
    if (!s.pending || s.status === 'needs_reconciliation') return false
    if (p.kind === 'tool' && !ports.allowed(p.action.name)) {
      log.send('revoke:' + token, { type: 'blocked', reason: 'revoked' })
      return false
    }
    const ref = { id: p.id, attempt: p.attempt }
    if (p.kind === 'tool') {
      const result = ports.execute(p.action)
      log.send('finish:' + token, { type: 'observed', ...ref, result })
      return true
    }
    // Filter the transient projection only. Replay must retain the original facts.
    s.manifest.tools = s.manifest.tools.filter((t) => ports.allowed(t.name))
    s.manifest.skills = s.manifest.skills.filter((skill) => ports.allowed('skill.' + skill.name))
    s.history = s.history.filter((h) => ports.allowed(h.action.name))
    let context
    try {
      context = ports.context(
        s,
        s.history.filter((h) => h.action.name.startsWith('skill.')).map((h) => h.result),
      )
    } catch (e) {
      log.send('failure:' + token, { type: 'blocked', reason: (e as Error).message })
      return false
    }
    const response = ports.model.call({ ...context, id: p.id, maxOutput: s.reserved })
    log.send(
      'finish:' + token,
      'error' in response
        ? { type: 'error', ...ref, reason: response.error }
        : { type: 'result', ...ref, usage: response.usage, reply: ports.strategy(response.reply) },
    )
    return true
  }
  function drain() {
    while (tick()) {}
    const state = log.state()
    if (['completed', 'failed'].includes(state.status)) ports.onSettled()
    return state
  }

  function start(user: string, manifest: Manifest, limits: Limits) {
    log.send('begin', { type: 'start', user, manifest, limits })
    return log.state()
  }
  function control(command: Command) {
    // Check the pending call and the exact arguments before consulting live grants.
    if (command.type === 'approve') decide(log.state(), command)
    const input: Command =
      command.type === 'approve' && !ports.allowed(command.action.name)
        ? { type: 'blocked', reason: 'revoked' }
        : command
    log.send('control:' + log.history().length, input)
    return drain()
  }
  return {
    start,
    drain,
    tick,
    recover,
    events: log.history,
    replay: log.state,
    subscribe: log.subscribe,
    reconcile: (id: string, result: string) => control({ type: 'reconcile', id, result }),
    approve: (id: string, action: Action) => control({ type: 'approve', id, action }),
    deny: (id: string, action: Action) => control({ type: 'deny', id, action }),
    pause: () => control({ type: 'pause' }),
    resume: () => control({ type: 'resume' }),
    cancel: () => control({ type: 'cancel' }),
  }
}
