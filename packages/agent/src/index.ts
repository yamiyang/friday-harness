import { compileContext, resolveManifest } from '@friday/harness'
import { MemoryStore, MockHands, mockTools } from '@friday/memory'
import {
  digest,
  scopeKey,
  type Limits,
  type Scope,
  type ModelEvent,
  type Turn,
  type Action,
} from '@friday/protocol'
import { openAICompatible, type CompatibleOptions } from '@friday/provider-compatible'
import { asyncCoordinator, journal } from '@friday/runtime'

export interface FridayOptions extends CompatibleOptions {
  scope?: Scope
  grants?: string[]
  files?: Record<string, string>
  env?: Record<string, string>
  limits?: Partial<Limits>
  onEvent?: (event: ModelEvent) => void
}

function configure(options: FridayOptions) {
  const { onEvent } = options
  const provider = openAICompatible(options)
  const base = structuredClone(
    options.scope ?? {
      tenant: 'local',
      workspace: 'workspace',
      principal: 'user',
      session: 'session',
      run: '1',
    },
  )
  const hands = new MockHands(options.files ?? {}, options.env ?? {})
  const grants = new Set(options.grants)
  const manifest = resolveManifest([], mockTools, [...grants], {
    agent: 'friday@2',
    provider: 'openai-compatible@1',
    model: options.model,
    endpoint: digest(options.baseURL),
    runtime: 'memory@1',
    hands: 'mock@1',
    template: 'chat@1',
  })
  const limits = {
    steps: 20,
    tokens: 32768,
    context: 65536,
    reserve: 2048,
    retries: 0,
    ...options.limits,
  }
  const turns: Turn[] = []
  function start(run: string) {
    const log = journal(new MemoryStore(), { ...base, run })
    const runtime = asyncCoordinator(log, {
      model: provider,
      allowed: (name) => grants.has(name),
      strategy: (reply) => reply,
      context(state, skills) {
        const context = compileContext(state, skills)
        const previous = [...turns]
        while (previous.length && JSON.stringify(previous).length + context.tokens > limits.context)
          previous.shift()
        return { ...context, previous }
      },
      execute: (action) => hands.execute(action),
      onEvent,
    })
    const { approve, deny, cancel, events, replay, subscribe, pause, resume } = runtime
    return {
      approve,
      deny,
      cancel,
      events,
      replay,
      subscribe,
      pause,
      resume,
      revoke: (tool: string) => grants.delete(tool),
      get hands() {
        return { calls: structuredClone(hands.calls), revision: hands.revision }
      },
      async run(user: string) {
        if (log.history().length) throw Error('ALREADY_STARTED')
        runtime.start(user, manifest, limits)
        return runtime.drain()
      },
    }
  }

  return {
    start,
    base,
    remember(user: string, assistant: string) {
      turns.push({ user, assistant })
      while (turns.length && JSON.stringify(turns).length > limits.context) turns.shift()
    },
  }
}

export function createFriday(options: FridayOptions) {
  const { start, base } = configure(options)
  return start(base.run)
}

// Completed turns share a virtual workspace. Each decision loop has its own journal and budget.
export function createFridaySession(options: FridayOptions) {
  const { start, base, remember } = configure(options)
  scopeKey(base)
  let busy = false
  let seq = 0
  return {
    async send(user: string, review?: (action: Action) => Promise<boolean>) {
      if (busy) throw Error('BUSY')
      busy = true
      try {
        const run = start(base.run + '/' + ++seq)
        let state = await run.run(user)
        while (state.approval) {
          const action = state.approval
          const decision =
            (await review?.(structuredClone(action))) === true ? run.approve : run.deny
          state = await decision('tool-' + state.step, action)
        }
        if (state.status === 'completed') remember(user, state.output)
        return state
      } finally {
        busy = false
      }
    },
  }
}
