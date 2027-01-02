import { timingSafeEqual } from 'node:crypto'
import {
  bodyTools,
  scopeKey,
  digest,
  type BodyRequest,
  type BodyStatus,
  type Scope,
} from '@friday/protocol'
import { command, type Sandbox } from './docker.js'

export type Binding = Omit<Scope, 'run'>
export {
  BODY_FILE_TOOLS,
  BODY_TOOLS,
  bodyTools,
  type BodyToolName,
} from '@friday/protocol'
const retryable: ReadonlySet<string> = new Set(['fs.read', 'fs.grep', 'fs.glob', 'fs.list'])
export type Config = { scope: Binding; token: string; box: Sandbox; exec?: boolean }
export function bindingKey(scope: Binding) {
  return scopeKey({ ...scope, run: '_' })
}
export function bearer(token: string) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw Error('INVALID_BODY_TOKEN')
  return 'Bearer ' + token
}
type Entry = {
  fingerprint?: string
  receipt: BodyStatus
  done?: Promise<void>
  stop?: AbortController
}

// A worker owns one session for its lifetime.
export function createWorker({ scope, token, box, exec = false }: Config) {
  const secret = Buffer.from(bearer(token))
  const id = 'docker@1:' + crypto.randomUUID()
  const { owner, tools, launch, lookup } = operations(id, scope, box, exec)
  return (key: string, input: unknown) => {
    const provided = Buffer.from(key)
    if (secret.length !== provided.length || !timingSafeEqual(secret, provided))
      throw Error('DENIED')
    const rpc = input as {
      version: number
      scope: Binding
      method: string
      id: string
      data: unknown
    }
    if (rpc.version !== 1 || bindingKey(rpc.scope) !== owner) throw Error('DENIED')
    if (rpc.method === 'connect') return { id, tools: [...tools] }
    if (rpc.id !== id) throw Error('DENIED')
    if (rpc.method === 'execute') return launch(rpc.data as BodyRequest).receipt
    return lookup(rpc.method, rpc.data)
  }
}

// Both local sessions and authenticated workers fence retries before dispatch.
export function operations(id: string, scope: Binding, box: Pick<Sandbox, 'run'>, exec: boolean) {
  const owner = bindingKey(scope)
  const tools = bodyTools(exec)
  const ledger = new Map<string, Entry>()
  let busy = false
  function save(key: string, entry: Entry) {
    // One operation runs at a time, so an old finished receipt can no longer be asked for.
    if (ledger.size >= 256)
      for (const [old, { receipt }] of ledger)
        if (receipt.status !== 'running') {
          ledger.delete(old)
          break
        }
    ledger.set(key, entry)
  }
  function launch(req: BodyRequest) {
    scopeKey(req.scope)
    if (
      req.version !== 1 ||
      req.bodyId !== id ||
      bindingKey(req.scope) !== owner ||
      !(tools as readonly string[]).includes(req.action.name)
    )
      throw Error('DENIED')
    const { operationId, attempt, executionId } = req
    if (
      !Number.isSafeInteger(attempt) ||
      attempt < 1 ||
      (attempt > 1 && !retryable.has(req.action.name)) ||
      typeof req.manifestDigest !== 'string' ||
      typeof operationId !== 'string' ||
      Object.keys(req.action).some((key) => !['providerCallId', 'name', 'args'].includes(key)) ||
      (req.action.providerCallId !== undefined && typeof req.action.providerCallId !== 'string') ||
      !/^[a-f0-9]{64}$/.test(req.manifestDigest) ||
      !/^[a-f0-9]{64}$/.test(operationId) ||
      executionId !== operationId + '/' + attempt
    )
      throw Error('INVALID_REQUEST')
    command(req.action)
    const fingerprint = digest(req)
    const old = ledger.get(executionId)
    if (old) {
      if (old.fingerprint && old.fingerprint !== fingerprint) throw Error('CONFLICT')
      return old
    }
    if (busy) throw Error('BUSY')
    const stop = new AbortController()
    const entry: Entry = { fingerprint, stop, receipt: { executionId, status: 'running' } }
    save(executionId, entry)
    busy = true
    function settle(receipt: BodyStatus) {
      busy = false
      if (!stop.signal.aborted) entry.receipt = receipt
    }
    entry.done = box.run(structuredClone(req.action), stop.signal).then(
      (result) => settle({ executionId, status: 'completed', result }),
      () => settle({ executionId, status: 'failed' }),
    )
    return entry
  }
  function lookup(method: string, executionId: unknown): BodyStatus {
    if (typeof executionId !== 'string' || !/^[a-f0-9]{64}\/[1-9][0-9]{0,15}$/.test(executionId))
      throw Error('INVALID_REQUEST')
    const entry = ledger.get(executionId)
    if (method === 'inspect') return entry?.receipt ?? { executionId, status: 'unknown' }
    if (method !== 'cancel') throw Error('INVALID_REQUEST')
    const receipt = { executionId, status: 'cancelled' } as const
    if (!entry) save(executionId, { receipt })
    else if (entry.receipt.status === 'running') {
      entry.receipt = receipt
      entry.stop!.abort()
    } else return entry.receipt
    return receipt
  }
  return { owner, tools, launch, lookup }
}
