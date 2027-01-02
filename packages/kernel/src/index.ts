import {
  toolError,
  type State,
  type Fact,
  type Command,
  type Action,
  type Effect,
  type ToolErrorCode,
} from '@friday/protocol'
export function canStart(used: number, limit: number) {
  return used < limit
}
export function initial(): State {
  return {
    cancelRequested: false,
    approval: null,
    status: 'queued',
    user: '',
    step: 0,
    used: 0,
    reserved: 0,
    pending: null,
    output: '',
    history: [],
    manifest: { digest: '', versions: {}, tools: [], skills: [] },
    limits: { steps: 0, tokens: 0, reserve: 0, retries: 0, context: 0 },
  }
}
export function evolve(state: State, fact: Fact): State {
  return { ...state, ...structuredClone(fact.changes) }
}
function stop(reason: string): Fact {
  return {
    name: reason,
    changes: { status: 'failed', approval: null, output: reason, pending: null, reserved: 0 },
  }
}
function request(s: State, changes: Partial<State>): Fact {
  const { limits, step } = s
  if (!canStart(step, limits.steps)) return stop('step_limit_reached')
  if (limits.reserve === 0 || s.used > limits.tokens - limits.reserve)
    return stop('budget_exhausted')
  return {
    name: 'model_requested',
    changes: {
      ...changes,
      status: s.status === 'paused' ? 'paused' : 'running',
      step: step + 1,
      reserved: limits.reserve,
      pending: { id: 'model-' + (step + 1), kind: 'model', started: false, attempt: 1 },
    },
  }
}
function requireState(valid: unknown): asserts valid {
  if (!valid) throw Error('INVALID_STATE')
}
function observe(s: State, action: Action, result: string, failed?: true): Fact {
  const changes = { history: [...s.history, { action, result, ...(failed && { failed }) }] }
  if (s.cancelRequested)
    return { name: 'cancelled', changes: { ...changes, status: 'cancelled', pending: null } }
  const next = request(s, changes)
  return next.name === 'model_requested'
    ? { ...next, name: 'tool_observed' }
    : { ...next, changes: { ...next.changes, ...changes } }
}
function strings(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string'))
}
function tool(s: State, action: Action, approved: boolean, used: number): Fact {
  const candidate: Partial<Action> =
    action && typeof action === 'object' && !Array.isArray(action) ? action : {}
  const name = typeof candidate.name === 'string' ? candidate.name : ''
  const args = candidate.args
  const spec = name ? s.manifest.tools.find((t) => t.name === name) : undefined
  const call: Action = {
    ...(typeof candidate.providerCallId === 'string' && candidate.providerCallId
      ? { providerCallId: candidate.providerCallId }
      : {}),
    name: name || 'invalid',
    args: strings(args),
  }
  function reject(code: ToolErrorCode): Fact {
    // Only registered calls with a valid envelope can be answered. Invalid or
    // unknown calls return a tool error to the model and keep the loop going.
    const event = observe({ ...s, used }, call, toolError(code), true)
    event.changes.used = used
    return event
  }
  if (!spec) return reject('UNKNOWN_TOOL')
  const optional = spec.optional ?? []
  if (
    candidate.invalid === true ||
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    Object.keys(args).some((k) => !spec.fields.includes(k)) ||
    spec.fields.some((k) =>
      optional.includes(k)
        ? Object.hasOwn(args, k) &&
          typeof args[k] !== 'string' &&
          !(
            Array.isArray(args[k]) &&
            (args[k] as unknown[]).every((value) => typeof value === 'string')
          )
        : !Object.hasOwn(args, k) || typeof args[k] !== 'string',
    )
  )
    return reject('INVALID_ARGUMENTS')
  const accepted: Action = { ...call, name: spec.name, args }
  const changes = { used, reserved: 0 }
  if (spec.approval && !approved)
    return {
      name: 'approval_requested',
      changes: { ...changes, approval: accepted, pending: null },
    }
  return {
    name: 'tool_requested',
    changes: {
      ...changes,
      approval: null,
      pending: {
        kind: 'tool',
        action: accepted,
        id: 'tool-' + s.step,
        attempt: 1,
        started: false,
        write: spec.write,
      },
    },
  }
}
function retry(p: Effect): Fact {
  return {
    name: 'retry',
    changes: { pending: { ...p, attempt: p.attempt + 1, started: false } },
  }
}
function unknownWrite(cancelRequested: boolean): Fact {
  return { name: 'outcome_unknown', changes: { status: 'needs_reconciliation', cancelRequested } }
}
export function decide(s: State, c: Command): Fact {
  const p = s.pending
  if (['completed', 'failed', 'cancelled'].includes(s.status)) throw Error('TERMINAL')
  switch (c.type) {
    case 'start': {
      requireState(s.status === 'queued')
      if (!c.user.trim()) throw Error('INVALID_INPUT')
      if (
        ![
          c.limits.steps,
          c.limits.tokens,
          c.limits.reserve,
          c.limits.retries,
          c.limits.context,
        ].every((v) => Number.isSafeInteger(v) && v >= 0) ||
        (c.limits.responseRetries !== undefined &&
          (!Number.isSafeInteger(c.limits.responseRetries) || c.limits.responseRetries < 0)) ||
        (c.limits.timeoutRetries !== undefined &&
          (!Number.isSafeInteger(c.limits.timeoutRetries) || c.limits.timeoutRetries < 0))
      )
        throw Error('INVALID_LIMIT')
      const changes = { user: c.user, limits: c.limits, manifest: c.manifest }
      return request({ ...s, ...changes }, changes)
    }
    case 'pause':
      requireState(s.status === 'running')
      return { name: 'paused', changes: { status: 'paused' } }
    case 'resume':
      requireState(s.status === 'paused')
      return { name: 'resumed', changes: { status: 'running' } }
    case 'cancel':
      if (p?.started && p.kind === 'tool' && p.write) return unknownWrite(true)
      return {
        name: 'cancelled',
        changes: { status: 'cancelled', pending: null, reserved: 0, approval: null },
      }
    case 'approve':
    case 'deny':
      requireState(
        s.status === 'running' &&
          s.approval &&
          c.id === 'tool-' + s.step &&
          JSON.stringify(c.action) === JSON.stringify(s.approval),
      )
      return c.type === 'deny' ? stop('denied') : tool(s, s.approval, true, s.used)
    case 'blocked':
      return stop(c.reason)
    case 'claim':
      requireState(s.status === 'running' && p && !p.started)
      return { name: 'started', changes: { pending: { ...p, started: true } } }
    case 'spend':
      // Host inference beside the pending decision. Its reservation stays intact.
      requireState(
        p?.started &&
          p.kind === 'model' &&
          Number.isSafeInteger(c.usage) &&
          c.usage >= 0 &&
          s.used <= s.limits.tokens - s.reserved - c.usage,
      )
      return { name: 'context_compacted', changes: { used: s.used + c.usage } }
    case 'reconcile':
      requireState(s.status === 'needs_reconciliation' && p && p.id === c.id)
      return decide({ ...s, status: 'running' }, { ...c, type: 'observed', attempt: p.attempt })
    case 'observed':
    case 'error':
    case 'result':
      if (!p?.started || p.id !== c.id || p.attempt !== c.attempt) throw Error('STALE')
      if (c.type === 'observed') {
        requireState(p.kind === 'tool')
        return observe(s, p.action, c.result, c.failed)
      }
      if (c.type === 'error' && p.kind === 'tool' && p.write) return unknownWrite(false)
      if (c.type === 'error') {
        const transient =
          c.reason === 'timeout' ||
          c.reason === 'http_408' ||
          c.reason === 'http_504' ||
          c.reason === 'transport_error'
        const limit =
          p.kind === 'model' && c.reason === 'invalid_response'
            ? (s.limits.responseRetries ?? Number.MAX_SAFE_INTEGER)
            : p.kind === 'model' && transient
              ? (s.limits.timeoutRetries ?? 2)
              : s.limits.retries
        return p.attempt > limit ? stop(c.reason) : retry(p)
      }
      requireState(p.kind === 'model')
      if (!Number.isSafeInteger(c.usage) || c.usage < 0 || c.usage > s.reserved)
        return stop('invalid_usage')
      if (c.reply?.kind === 'tool') return tool(s, c.reply.action, false, s.used + c.usage)
      if (c.reply?.kind !== 'text' || typeof c.reply.text !== 'string') return stop('invalid_reply')
      return {
        name: 'completed',
        changes: {
          status: 'completed',
          used: s.used + c.usage,
          reserved: 0,
          pending: null,
          output: c.reply.text,
        },
      }
  }
  throw Error('INVALID_COMMAND')
}
