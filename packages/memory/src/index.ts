import type { Store, Log } from '@friday/runtime'
export class MemoryStore implements Store {
  private leases = new Map<string, { generation: number; until: number }>()
  acquire(scope: Scope, ttl: number): Store {
    const id = scopeKey(scope)
    const prior = this.leases.get(id)
    if (prior && prior.until > this.time()) throw Error('BUSY')
    const generation = (prior?.generation ?? 0) + 1
    this.leases.set(id, { generation, until: this.time() + ttl })
    const verify = (key: string) => {
      if (key !== id) throw Error('ACCESS')
      const current = this.leases.get(id)!
      if (current.generation !== generation || current.until <= this.time()) throw Error('LEASE')
    }
    return {
      time: this.time,
      read: (key) => {
        verify(key)
        return this.read(key)
      },
      commit: (key, log) => {
        verify(key)
        this.commit(key, log)
      },
    }
  }
  private logs = new Map<string, Log>()
  failNext = false
  constructor(readonly time = () => 0) {}
  read(key: string): Log {
    return structuredClone(this.logs.get(key) ?? { events: [], receipts: new Map(), outbox: null })
  }
  commit(key: string, next: Log) {
    if (this.failNext) {
      this.failNext = false
      throw Error('COMMIT')
    }
    if ((this.logs.get(key)?.events.length ?? 0) !== next.events.length - 1) throw Error('REVISION')
    this.logs.set(key, structuredClone(next))
  }
}
import {
  scopeKey,
  digest,
  type Layer,
  type Scope,
  type Manifest,
  type Resource,
} from '@friday/protocol'
export class Registry {
  private layers = new Map<string, Resource[]>()
  publish(layer: Layer, r: Resource) {
    if (!r.version) throw Error('INVALID_RESOURCE')
    const id = JSON.stringify([layer.tenant, layer.workspace])
    const entries = this.layers.get(id) ?? []
    if (entries.some((x) => x.key === r.key && x.version === r.version)) throw Error('IMMUTABLE')
    this.layers.set(id, [...entries, structuredClone(r)])
  }
  private all(s: Scope) {
    return [
      [null, null],
      [s.tenant, null],
      [s.tenant, s.workspace],
    ].flatMap((key) => this.layers.get(JSON.stringify(key)) ?? [])
  }
  list(s: Scope) {
    return structuredClone([...new Map(this.all(s).map((x) => [x.key, x])).values()])
  }
  pin(s: Scope, m: Manifest) {
    const { digest: expected, ...data } = m
    if (expected !== digest(data)) throw Error('DIGEST')
    return Object.entries(m.versions)
      .filter(([k]) => k.startsWith('content:'))
      .map(([k, hash]) => {
        const r = this.all(s).find((x) => x.key === k.slice(8) && digest(x) === hash)
        if (!r) throw Error('MISSING_RESOURCE')
        return structuredClone(r)
      })
  }
}

import type { Action, Tool } from '@friday/protocol'
export const mockTools: Tool[] = [
  { name: 'fs.write', fields: ['path', 'content'], approval: true, write: true },
  { name: 'fs.read', fields: ['path'], approval: false, write: false },
  { name: 'env.read', fields: ['key'], approval: false, write: false },
  { name: 'test.run', fields: [], approval: false, write: false },
]
for (const tool of mockTools) {
  Object.freeze(tool.fields)
  Object.freeze(tool)
}
Object.freeze(mockTools)
export class VirtualWorkspace {
  readonly calls: Action[] = []
  private files: Map<string, string>
  private env: Map<string, string>
  revision = 0
  constructor(files: Record<string, string>, env: Record<string, string>) {
    this.files = new Map(Object.entries(files))
    this.env = new Map(Object.entries(env))
  }
  execute(action: Action) {
    this.calls.push(structuredClone(action))
    const { name, args } = action
    if (name === 'test.run') return 'passed'
    if (name === 'env.read') return this.env.get(args.key!) ?? 'NOT_FOUND'
    if (name !== 'fs.read' && name !== 'fs.write') return 'UNKNOWN_TOOL'
    const path = args.path!
    if (path.includes('\\') || path.split('/').some((x) => ['', '..', '.'].includes(x)))
      return 'INVALID_PATH'
    if (name === 'fs.read') return this.files.get(path) ?? 'NOT_FOUND'
    this.files.set(path, args.content!)
    return 'written:' + ++this.revision
  }
}

import type { Body, BodyRequest, BodyStatus, BodyEvent } from '@friday/protocol'
/** @deprecated Synchronous TestKit compatibility. */
export { VirtualWorkspace as MockHands }

export class MockBody implements Body {
  readonly id = 'mock@1'
  private owner?: string
  private readonly receipts = new Map<string, { payload: string; result: string }>()
  private readonly cancelled = new Set<string>()
  private readonly workspace: VirtualWorkspace
  constructor(files: Record<string, string> = {}, env: Record<string, string> = {}) {
    this.workspace = new VirtualWorkspace(files, env)
  }
  get revision() {
    return this.workspace.revision
  }
  get calls() {
    return structuredClone(this.workspace.calls)
  }
  private bind(scope: Scope) {
    const owner = scopeKey({ ...scope, run: 'session' })
    this.owner ??= owner
    if (this.owner !== owner) throw Error('BODY_SCOPE')
  }
  async capabilities(scope: Scope) {
    this.bind(scope)
    return mockTools.map((t) => t.name)
  }
  async *execute(request: BodyRequest, signal: AbortSignal): AsyncGenerator<BodyEvent> {
    const { executionId } = request
    if (request.version !== 1 || request.bodyId !== this.id) throw Error('BODY_PROTOCOL')
    const payload = digest(request)
    const receipt = this.receipts.get(executionId)
    if (receipt && receipt.payload !== payload) throw Error('BODY_CONFLICT')
    this.bind(request.scope)
    if (signal.aborted || this.cancelled.has(executionId)) {
      yield { executionId, type: 'failed', retryable: false }
      return
    }
    const result = receipt?.result ?? this.workspace.execute(request.action)
    this.receipts.set(executionId, { payload, result })
    yield { executionId, type: 'completed', result }
  }
  async cancel(executionId: string) {
    if (!this.receipts.has(executionId)) this.cancelled.add(executionId)
  }
  async inspect(executionId: string): Promise<BodyStatus> {
    const receipt = this.receipts.get(executionId)
    if (receipt) return { executionId, status: 'completed', result: receipt.result }
    return { executionId, status: this.cancelled.has(executionId) ? 'cancelled' : 'unknown' }
  }
}
