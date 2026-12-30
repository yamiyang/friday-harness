import { compileContext, resolveManifest, systemPrompt, type PromptOptions } from '@friday/harness'
import { MemoryStore } from '@friday/memory'
import { LocalBody } from '@friday/body'
import {
  digest,
  type Body,
  type BodyEvent,
  type Tool,
  type State,
  scopeKey,
  type Limits,
  type Scope,
  type ModelEvent,
  type Turn,
  type Action,
} from '@friday/protocol'
import { openAICompatible, type CompatibleOptions } from '@friday/provider-compatible'
import { asyncCoordinator, journal, discoverBody } from '@friday/runtime'

export type { Body, BodyEvent, BodyRequest, BodyStatus } from '@friday/protocol'

export interface FridayOptions extends CompatibleOptions {
  /** Completed chat pairs from the same authorized conversation, oldest first. */
  previous?: readonly Turn[]
  prompt?: PromptOptions
  body?: Body
  tools?: Tool[]
  /** Receives a detached action and its committed result before the next model request. */
  onToolResult?: (action: Action, result: string) => void
  onBodyEvent?: (event: Extract<BodyEvent, { type: 'progress' }>) => void
  scope?: Scope
  grants?: string[]
  reviewReads?: boolean
  root?: string
  limits?: Partial<Limits>
  onModelStart?: () => void
  onEvent?: (event: ModelEvent) => void
}

// Project only the two text fields. Restoring a conversation never replays an action,
// grants a tool or changes the system prompt. Only the contiguous recent tail fits.
function recent(limit: number, history: readonly Turn[] = []): Turn[] {
  if (!Array.isArray(history)) throw Error('INVALID_HISTORY')
  const selected: Turn[] = []
  let size = 1 // Opening bracket. Charge a separator or final bracket per pair.
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i]
    if (typeof item?.user !== 'string' || typeof item.assistant !== 'string')
      throw Error('INVALID_HISTORY')
    const turn = { user: item.user, assistant: item.assistant }
    size += JSON.stringify(turn).length + 1
    if (size > limit) break
    selected.push(turn)
  }
  return selected.reverse()
}

function configure(options: FridayOptions) {
  const { onEvent, onBodyEvent, onToolResult } = options
  const provider = openAICompatible(options)
  const { tenant, workspace, principal, session, run } = options.scope ?? {
    tenant: 'local',
    workspace: 'workspace',
    principal: 'user',
    session: crypto.randomUUID(),
    run: crypto.randomUUID(),
  }
  const base = { tenant, workspace, principal, session, run }
  scopeKey(base)
  // Old virtual fixtures and service tenants must never inherit host access.
  if ('files' in options || 'env' in options || (!options.body && tenant !== 'local'))
    throw Error('EXPLICIT_BODY_REQUIRED')
  const body: Body | undefined =
    options.body ??
    (options.grants?.length ? new LocalBody({ scope: base, root: options.root }) : undefined)
  const files: Tool[] = [
    { name: 'fs.write', fields: ['path', 'content'], write: true, approval: true },
    { name: 'fs.read', fields: ['path'], write: false, approval: options.reviewReads === true },
  ]
  const bodyId = body ? body.id : 'none'
  if (typeof bodyId !== 'string' || !bodyId.trim()) throw Error('INVALID_BODY')
  const extra = structuredClone(options.tools ?? [])
  for (const tool of extra) {
    if (
      typeof tool.write !== 'boolean' ||
      typeof tool.approval !== 'boolean' ||
      (tool.write && !tool.approval) ||
      (tool.name === 'sandbox.exec' && !tool.write) ||
      files.some((t) => t.name === tool.name) ||
      !Array.isArray(tool.fields) ||
      !tool.fields.every((k) => typeof k === 'string')
    )
      throw Error('INVALID_BODY_TOOL')
  }
  const catalog = [...files, ...extra]
  const grants = new Set(options.grants)
  const prompt = structuredClone(options.prompt)
  const versions = {
    ...(prompt ? { prompt: 'system@1:' + digest(prompt) } : {}),
    agent: 'friday@2',
    provider: 'openai-compatible@1',
    model: options.model,
    endpoint: digest(options.baseURL),
    runtime: 'memory@1',
    body: bodyId,
    template: 'chat@1',
  }
  const limits = {
    steps: 20,
    tokens: 32768,
    context: 65536,
    reserve: 2048,
    retries: 0,
    ...options.limits,
  }
  let turns = recent(limits.context, options.previous)
  function start(run: string) {
    const scope = { ...base, run }
    const log = journal(new MemoryStore(), scope)
    if (onToolResult) {
      // The journal delivers detached events after commit, including receipt recovery.
      log.subscribe(async ({ fact: { changes } }) => {
        const entry = changes.history?.at(-1)
        if (!entry || changes.status === 'cancelled' || !grants.has(entry.action.name)) return
        try {
          await onToolResult(entry.action, entry.result)
        } catch {
          // A display failure cannot invalidate an already committed operation.
        }
      })
    }
    let started = false
    const discovery = new AbortController()
    const runtime = asyncCoordinator(log, {
      model: provider,
      allowed: (name) => grants.has(name),
      strategy: (reply) => reply,
      context(state, skills) {
        const system = prompt ? systemPrompt(prompt, state.manifest.tools) : ''
        const context = compileContext(
          { ...state, limits: { ...state.limits, context: limits.context - system.length } },
          skills,
        )
        context.tokens += system.length
        const previous = recent(limits.context - context.tokens, turns)
        return { ...context, previous, system }
      },
      ...(body ? { body } : {}),
      onModelStart: options.onModelStart,
      onBodyEvent,
      onEvent,
    })
    const { approve, deny, cancel, events, replay, subscribe, pause, resume, reconcileBody } =
      runtime
    function trace() {
      const calls = runtime.bodyCalls()
      return {
        calls,
        revision: calls.length ? body!.revision : 0,
      }
    }
    return {
      approve,
      reconcileBody,
      deny,
      cancel() {
        discovery.abort()
        return cancel()
      },
      events,
      replay,
      subscribe,
      pause,
      resume,
      revoke: (tool: string) => grants.delete(tool),
      get body() {
        return { id: bodyId, ...trace() }
      },
      /** @deprecated Use body. */
      get hands() {
        return trace()
      },
      async run(user: string) {
        if (started) throw Error('ALREADY_STARTED')
        started = true
        const names: readonly string[] = body
          ? await discoverBody(body, scope, discovery.signal)
          : []
        if (log.state().status === 'cancelled') return log.state()
        const manifest = resolveManifest(
          [],
          catalog.filter((t) => names.includes(t.name)),
          [...grants],
          versions,
        )
        runtime.start(user, manifest, limits)
        return runtime.drain()
      },
    }
  }

  return {
    start,
    base,
    remember(user: string, assistant: string) {
      turns = recent(limits.context, [...turns, { user, assistant }])
    },
  }
}

export function createFriday(options: FridayOptions) {
  const { start, base } = configure(options)
  return start(base.run)
}

// Completed turns share one workspace. Each decision loop has its own journal and budget.
export function createFridaySession(options: FridayOptions) {
  const { start, base, remember } = configure(options)
  scopeKey(base)
  let busy = false
  let seq = 0
  type Review = (action: Action) => Promise<boolean>
  type Run = ReturnType<typeof start>
  let pending: Run | undefined
  async function finish(run: Run, state: State, review?: Review) {
    while (state.approval) {
      const action = state.approval
      const decision = (await review?.(structuredClone(action))) === true ? run.approve : run.deny
      state = await decision('tool-' + state.step, action)
    }
    if (state.status === 'needs_reconciliation') pending = run
    if (state.status === 'completed') remember(state.user, state.output)
    return state
  }
  async function exclusive(turn: () => Promise<State>) {
    if (busy) throw Error('BUSY')
    busy = true
    try {
      return await turn()
    } finally {
      busy = false
    }
  }
  return {
    send(user: string, review?: Review) {
      return exclusive(async () => {
        if (pending) throw Error('NEEDS_RECONCILIATION')
        const run = start(base.run + '/' + ++seq)
        return finish(run, await run.run(user), review)
      })
    },
    reconcileBody(review?: Review) {
      return exclusive(async () => {
        if (!pending) throw Error('INVALID_STATE')
        const run = pending
        const state = await run.reconcileBody()
        pending = undefined
        return finish(run, state, review)
      })
    },
  }
}
