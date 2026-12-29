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
