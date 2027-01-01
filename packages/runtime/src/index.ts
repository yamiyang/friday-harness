import {
  digest,
  ToolFailure,
  toolError,
  type ToolErrorCode,
  type State,
  type Reply,
  type Body,
  type BodyEvent,
  type BodyRequest,
  type ModelEvent,
  type ModelProvider,
  scopeKey,
  type Scope,
  type RunEvent,
  type Command,
  type Effect,
  type ModelInput,
  type ChatInput,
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
  return advance(scope, events, offset, structuredClone(snapshot?.state ?? initial()))
}
function advance(scope: Scope, events: RunEvent[], offset: number, from: State) {
  return events.slice(offset).reduce((state, e, i) => {
    if (e.version !== 1 || scopeKey(e.scope) !== scopeKey(scope) || e.seq !== offset + i + 1)
      throw Error('INVALID_LOG')
    return evolve(state, e.fact)
  }, from)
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
  const history = () => structuredClone(db.read(key).events)
  // Events are append-only, so each read applies the new ones to the last state.
  // Replaying the whole log per command costs seconds of CPU in a long run.
  let latest: { seq: number; state: State } | undefined
  function project(events: RunEvent[]) {
    const state = latest
      ? advance(scope, events, latest.seq, latest.state)
      : replay(scope, events, snapshot)
    latest = { seq: events.length, state }
    return state
  }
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
    const state = project(log.events)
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
    state: () => structuredClone(project(db.read(key).events)),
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
type Journal = ReturnType<typeof journal>
type CommonPorts = Omit<Ports, 'model' | 'onSettled' | 'execute'>
function driver(log: Journal, ports: CommonPorts) {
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
  function prepare(onUndispatchedWrite?: (id: string) => void) {
    const p = log.effect()
    if (!p || p.started || log.state().status !== 'running') return false
    if (p.kind === 'tool' && !ports.allowed(p.action.name)) {
      log.send('block:' + p.id, { type: 'blocked', reason: 'revoked' })
      return false
    }
    const token = p.id + '/' + p.attempt
    const claim = log.send('claim:' + token, { type: 'claim' })
    const s = log.state()
    // A subscriber may cancel the run or withdraw a grant on the claim event.
    if (!s.pending) return false
    if (s.status === 'needs_reconciliation') {
      onUndispatchedWrite?.(p.id)
      return false
    }
    if (p.kind === 'tool' && !ports.allowed(p.action.name)) {
      log.send('revoke:' + token, { type: 'blocked', reason: 'revoked' })
      return false
    }
    const ref = { id: p.id, attempt: p.attempt }
    function settle(command: Command) {
      log.send('finish:' + token, command)
    }
    if (p.kind === 'tool')
      return {
        kind: 'tool' as const,
        ref,
        settle,
        scope: claim.scope,
        action: p.action,
        write: p.write,
        retries: s.limits.retries,
        manifest: s.manifest,
      }
    // Filter the transient projection only. Replay must retain the original facts.
    s.manifest.tools = s.manifest.tools.filter((t) => ports.allowed(t.name))
    s.manifest.skills = s.manifest.skills.filter((skill) => ports.allowed('skill.' + skill.name))
    const unknownTool = toolError('UNKNOWN_TOOL')
    s.history = s.history.filter(
      (h) => ports.allowed(h.action.name) || h.result === unknownTool,
    )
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
    return {
      kind: 'model' as const,
      input: { ...context, id: p.id, maxOutput: s.reserved, definitions: s.manifest.tools },
      settle,
      complete(reply: Reply, usage: number) {
        log.send('finish:' + token, { type: 'result', ...ref, usage, reply: ports.strategy(reply) })
      },
      ref,
    }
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
    return log.state()
  }
  return {
    start,
    prepare,
    recover,
    events: log.history,
    replay: log.state,
    subscribe: log.subscribe,
    control,
  }
}

function controls<T>(input: (c: Command) => T) {
  return {
    reconcile: (id: string, result: string) => input({ type: 'reconcile', id, result }),
    approve: (id: string, action: Action) => input({ type: 'approve', id, action }),
    deny: (id: string, action: Action) => input({ type: 'deny', id, action }),
    resume: () => input({ type: 'resume' }),
  }
}

export function coordinator(log: Journal, ports: Ports) {
  const { prepare, control, ...api } = driver(log, ports)
  function tick() {
    const step = prepare()
    if (!step) return false
    if (step.kind === 'tool') {
      step.settle(inline(step, ports.execute))
      return true
    }
    const result = ports.model.call(step.input)
    if ('error' in result) step.settle({ type: 'error', ...step.ref, reason: result.error })
    else step.complete(result.reply, result.usage)
    return true
  }
  function drain() {
    while (tick()) {}
    const state = log.state()
    if (['completed', 'failed'].includes(state.status)) ports.onSettled()
    return state
  }
  const act = (cmd: Command) => {
    control(cmd)
    return drain()
  }
  return {
    ...api,
    tick,
    drain,
    ...controls(act),
    pause: () => act({ type: 'pause' }),
    cancel: () => act({ type: 'cancel' }),
  }
}

export type AsyncPorts = CommonPorts & {
  model: ModelProvider
  prepareInput?: (input: ChatInput, signal: AbortSignal) => Promise<void | 'CONTEXT_LIMIT'>
  onModelStart?: () => void
  onEvent?: (event: ModelEvent) => void
  onBodyEvent?: (event: Extract<BodyEvent, { type: 'progress' }>) => void
} & ({ body: Body; execute?: never } | { body?: never; execute?: Ports['execute'] })

type Prepared = Exclude<ReturnType<ReturnType<typeof driver>['prepare']>, false>
type ToolStep = Extract<Prepared, { kind: 'tool' }>
function identifiers(scope: Scope, ref: { id: string; attempt: number }) {
  const operationId = digest([scopeKey(scope), ref.id])
  return { operationId, executionId: operationId + '/' + ref.attempt }
}

function rejected(step: ToolStep, code?: ToolErrorCode): Command {
  return { type: 'observed', ...step.ref, result: toolError(code), failed: true }
}

// A write may have happened even though its reply was lost. Ask once for the receipt.
// Without one the model decides, knowing that the outcome is unknown. It never repeats by itself.
async function uncertain(
  body: Body,
  step: ToolStep,
  executionId: string,
  signal: AbortSignal,
): Promise<Command> {
  let receipt
  try {
    // A cancelled run is settled through reconcileBody instead.
    signal.throwIfAborted()
    receipt = await body.inspect(executionId)
  } catch {
    // The receipt is as unreachable as the reply was.
  }
  if (
    receipt?.status === 'completed' &&
    receipt.executionId === executionId &&
    typeof receipt.result === 'string' &&
    body.id === step.manifest.versions.body
  )
    return { type: 'observed', ...step.ref, result: receipt.result }
  return rejected(step, 'OUTCOME_UNKNOWN')
}

function executionError(step: ToolStep, error: unknown): Command {
  if (error instanceof ToolFailure) return rejected(step, error.code)
  return rejected(step, step.write ? 'OUTCOME_UNKNOWN' : undefined)
}

// Simulated worker loss must leave a claimed effect for a successor.
export class WorkerLost extends Error {}
function inline(step: ToolStep, execute: Ports['execute']): Command {
  try {
    return { type: 'observed', ...step.ref, result: execute(step.action) }
  } catch (error) {
    if (error instanceof WorkerLost) throw error
    return executionError(step, error)
  }
}
async function consumeBody(
  body: Body,
  request: BodyRequest,
  step: ToolStep,
  signal: AbortSignal,
  ports: AsyncPorts,
): Promise<Command> {
  const { executionId } = request
  const unknown = () => uncertain(body, step, executionId, signal)
  try {
    for await (const event of body.execute(request, signal)) {
      if (
        signal.aborted ||
        body.id !== step.manifest.versions.body ||
        event.executionId !== executionId
      )
        return step.write ? await unknown() : { type: 'blocked', reason: 'body_error' }
      if (event.type === 'progress' && typeof event.message === 'string') {
        if (ports.allowed(step.action.name))
          ports.onBodyEvent?.({ type: 'progress', executionId, message: event.message })
        continue
      }
      if (event.type === 'completed' && typeof event.result === 'string')
        return { type: 'observed', ...step.ref, result: event.result }
      if (event.type === 'failed') {
        if (step.write && event.outcome !== 'not_applied') return await unknown()
        if (!step.write && event.retryable === true && step.ref.attempt <= step.retries)
          return { type: 'error', ...step.ref, reason: 'body_error' }
        return rejected(step, event.code)
      }
      break
    }
  } catch (error) {
    if (!step.write || error instanceof ToolFailure) return executionError(step, error)
  }
  return step.write ? unknown() : rejected(step)
}

export async function discoverBody(
  body: Body,
  scope: Scope,
  signal: AbortSignal,
): Promise<readonly string[]> {
  try {
    const names = await Promise.race([
      body.capabilities(structuredClone(scope)),
      new Promise<never[]>((resolve) =>
        signal.addEventListener('abort', () => resolve([]), { once: true }),
      ),
    ])
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) throw Error()
    return [...names]
  } catch {
    throw Error('BODY_UNAVAILABLE')
  }
}

export function asyncCoordinator(log: Journal, ports: AsyncPorts) {
  const dispatched: Action[] = []
  const { prepare, control, ...api } = driver(log, ports)
  let busy = false
  let current: AbortController | undefined
  async function infer(
    step: Extract<Prepared, { kind: 'model' }>,
    signal: AbortSignal,
  ): Promise<ModelEvent> {
    if (ports.prepareInput) {
      try {
        const outcome = await ports.prepareInput(step.input, signal)
        if (outcome) return { type: 'error', code: outcome, retryable: false }
        if (step.input.definitions.some((t) => !ports.allowed(t.name)))
          return { type: 'error', code: 'revoked', retryable: false }
        signal.throwIfAborted()
      } catch {
        return { type: 'error', code: 'CONTEXT_ERROR', retryable: false }
      }
    }
    try {
      ports.onModelStart?.()
      signal.throwIfAborted()
      for await (const event of ports.model.generate(step.input, { signal })) {
        if (signal.aborted) break
        ports.onEvent?.(structuredClone(event))
        if (event.type === 'completed' || event.type === 'error') return event
      }
      return { type: 'error', code: 'incomplete_response', retryable: false }
    } catch {
      return { type: 'error', code: 'provider_error', retryable: false }
    }
  }
  async function requestCancellation(body: Body, id: string) {
    try {
      await body.cancel(id)
    } catch {
      // A lost acknowledgement leaves a claimed write pending reconciliation.
    }
  }
  function undispatched(id: string) {
    control({ type: 'reconcile', id, result: 'not_dispatched' })
  }
  let active: string | undefined
  async function execute(step: ToolStep, signal: AbortSignal) {
    const body = ports.body
    if (!body) {
      if (!ports.execute) return step.settle({ type: 'blocked', reason: 'body_unavailable' })
      step.settle(inline(step, ports.execute))
      return
    }
    const names = await discoverBody(body, step.scope, signal).catch(() => [] as string[])
    if (signal.aborted) {
      // This attempt has not crossed the adapter boundary, so its outcome is known.
      if (step.write) undispatched(step.ref.id)
      return
    }
    if (!ports.allowed(step.action.name)) {
      step.settle({ type: 'blocked', reason: 'revoked' })
      return
    }
    if (body.id !== step.manifest.versions.body) {
      step.settle({ type: 'blocked', reason: 'body_mismatch' })
      return
    }
    if (!names.includes(step.action.name)) {
      step.settle(rejected(step, 'UNAVAILABLE'))
      return
    }
    const request: BodyRequest = {
      version: 1,
      scope: step.scope,
      bodyId: body.id,
      manifestDigest: step.manifest.digest,
      ...identifiers(step.scope, step.ref),
      attempt: step.ref.attempt,
      action: structuredClone(step.action),
    }
    dispatched.push(step.action)
    active = request.executionId
    // Do not wait for a disconnected executor to acknowledge cancellation.
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
    const command = await Promise.race([aborted, consumeBody(body, request, step, signal, ports)])
    active = undefined
    if (command && !signal.aborted) step.settle(command)
  }
  async function reconcileBody() {
    if (busy) throw Error('BUSY')
    const { pending, status, manifest } = log.state()
    const body = ports.body
    if (
      status !== 'needs_reconciliation' ||
      !pending ||
      !body ||
      body.id !== manifest.versions.body
    )
      throw Error('INVALID_STATE')
    const { executionId } = identifiers(log.history()[0]!.scope, pending)
    busy = true
    try {
      const receipt = await body.inspect(executionId)
      if (
        body.id !== manifest.versions.body ||
        receipt.executionId !== executionId ||
        receipt.status !== 'completed' ||
        typeof receipt.result !== 'string'
      )
        throw Error()
      control({ type: 'reconcile', id: pending.id, result: receipt.result })
    } catch {
      throw Error('UNVERIFIED_BODY_RESULT')
    } finally {
      busy = false
    }
    return drain()
  }
  async function drain() {
    if (busy) throw Error('BUSY')
    busy = true
    try {
      for (;;) {
        const step = prepare(undispatched)
        if (!step) break
        current = new AbortController()
        if (step.kind === 'tool') {
          await execute(step, current.signal)
          current = undefined
          continue
        }
        // A provider may ignore the signal. Do not let its next iterator read
        // hold the caller after cancellation or commit a late result.
        const signal = current.signal
        const stopped = new Promise<undefined>((resolve) =>
          signal.addEventListener('abort', () => resolve(undefined), { once: true }),
        )
        const result = await Promise.race([stopped, infer(step, signal)])
        if (!result || signal.aborted) break
        current = undefined
        if (result.type === 'completed') step.complete(result.reply, result.usage)
        if (result.type === 'error')
          step.settle(
            result.retryable
              ? { type: 'error', ...step.ref, reason: result.code }
              : { type: 'blocked', reason: result.code },
          )
      }
      return log.state()
    } finally {
      current = undefined
      busy = false
    }
  }
  return {
    ...api,
    drain,
    reconcileBody,
    bodyCalls: () => structuredClone(dispatched),
    ...controls(async (cmd) => {
      if (busy) throw Error('BUSY')
      control(cmd)
      return drain()
    }),
    pause: () => control({ type: 'pause' }),
    cancel() {
      const state = control({ type: 'cancel' })
      current?.abort()
      if (active && ports.body) void requestCancellation(ports.body, active)
      return state
    },
  }
}
