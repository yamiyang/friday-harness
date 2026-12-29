import { compileContext, resolveManifest } from '@friday/harness'
import { MemoryStore, MockHands, mockTools } from '@friday/memory'
import { digest, type Limits, type Scope, type ModelEvent } from '@friday/protocol'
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

// One isolated run per instance. Only the provider closure retains the credential.
export function createFriday(options: FridayOptions) {
  const provider = openAICompatible(options)
  const scope = options.scope ?? {
    tenant: 'local',
    workspace: 'workspace',
    principal: 'user',
    session: 'session',
    run: '1',
  }
  const db = new MemoryStore()
  const log = journal(db, scope)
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
  const runtime = asyncCoordinator(log, {
    model: provider,
    allowed: (name) => grants.has(name),
    strategy: (reply) => reply,
    context: compileContext,
    execute: (action) => hands.execute(action),
    onEvent: options.onEvent,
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
