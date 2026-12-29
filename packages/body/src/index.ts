export { startDocker } from './docker.js'
export { createWorker, type Binding } from './worker.js'
import { setTimeout as delay } from 'node:timers/promises'
import type { Body, BodyStatus } from '@friday/protocol'
import { bearer, bindingKey, type Binding } from './worker.js'
export type RemoteOptions = { scope: Binding; url: string; token: string; transport?: typeof fetch }

export async function connectRemote({
  scope: source,
  url,
  token,
  transport = fetch,
}: RemoteOptions): Promise<Body> {
  const endpoint = new URL(url)
  if (
    (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash
  )
    throw Error('INVALID_BODY_URL')
  const { tenant, workspace, session, principal } = source
  const scope = { tenant, workspace, session, principal }
  const owner = bindingKey(scope)
  const headers = { authorization: bearer(token), 'content-type': 'application/json' }
  async function rpc(method: string, id?: string, data?: unknown, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(5000)
    try {
      const response = await transport(endpoint.origin + '/v1/body', {
        method: 'POST',
        redirect: 'error',
        headers,
        body: JSON.stringify({ method, version: 1, scope, id, data }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      if (!response.ok || !response.body) throw Error()
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const part of response.body) {
        size += part.byteLength
        if (size > 196608) throw Error()
        chunks.push(part)
      }
      return JSON.parse(Buffer.concat(chunks).toString())
    } catch {
      throw Error('REMOTE_UNAVAILABLE')
    }
  }
  async function discover() {
    const { id, tools } = await rpc('connect')
    if (
      !/^docker@1:[a-f0-9-]{36}$/.test(id) ||
      !Array.isArray(tools) ||
      tools.some((t) => !['fs.read', 'fs.write', 'sandbox.exec'].includes(t))
    )
      throw Error('REMOTE_UNAVAILABLE')
    return { id, tools }
  }
  const { id } = await discover()
  async function receipt(
    method: string,
    executionId: string,
    data: unknown,
    signal?: AbortSignal,
  ): Promise<BodyStatus> {
    const r = await rpc(method, id, data, signal)
    if (
      r.executionId !== executionId ||
      !['unknown', 'running', 'failed', 'completed', 'cancelled'].includes(r.status) ||
      (r.status === 'completed' && typeof r.result !== 'string')
    )
      throw Error('INVALID_RECEIPT')
    return r
  }
  return {
    id,
    async capabilities(binding) {
      if (bindingKey(binding) !== owner) throw Error('DENIED')
      const hello = await discover()
      if (hello.id !== id) throw Error('BODY_REPLACED')
      return hello.tools
    },
    async *execute(request, signal) {
      signal.throwIfAborted()
      if (bindingKey(request.scope) !== owner || request.bodyId !== id) throw Error('DENIED')
      const { executionId } = request
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(40000)])
      let state = await receipt('execute', executionId, request, deadline)
      while (state.status === 'running') {
        yield { type: 'progress', executionId, message: 'Running in Docker' }
        await delay(150, undefined, { signal: deadline })
        state = await receipt('inspect', executionId, executionId, deadline)
      }
      signal.throwIfAborted()
      if (state.status === 'completed')
        yield { type: 'completed', executionId, result: state.result }
      else yield { type: 'failed', executionId, retryable: false }
    },
    async cancel(key) {
      await receipt('cancel', key, key)
    },
    inspect(key) {
      return receipt('inspect', key, key)
    },
  }
}
export { serveDocker, settings } from './host.js'
