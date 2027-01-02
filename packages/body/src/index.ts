export { needsReview } from './permissions.js'
export {
  createLocalPolicy,
  localPolicyActive,
  readLocalPolicy,
  saveLocalPolicy,
  maxLeaseHours,
  type LocalPolicy,
} from './policy.js'
export { inspection, privateName } from './inspection.js'
export { startDocker } from './docker.js'
export {
  BODY_FILE_TOOLS,
  BODY_TOOLS,
  bodyTools,
  createWorker,
  type Binding,
  type BodyToolName,
} from './worker.js'
import { setTimeout as delay } from 'node:timers/promises'
import type { Body, BodyStatus } from '@friday/protocol'
import { BODY_TOOLS, bearer, bindingKey, type Binding } from './worker.js'
import { unusable, valid } from './docker.js'
import { COMMAND_MS } from './shell.js'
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
  return protocol(owner, rpc)
}

type RPC = (method: string, id?: string, data?: unknown, signal?: AbortSignal) => Promise<unknown>
async function protocol(owner: string, rpc: RPC): Promise<Body> {
  async function discover() {
    const { id, tools } = (await rpc('connect')) as { id: string; tools: string[] }
    if (
      !/^docker@1:[a-f0-9-]{36}$/.test(id) ||
      !Array.isArray(tools) ||
      tools.some((t) => !(BODY_TOOLS as readonly string[]).includes(t))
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
    const r = (await rpc(method, id, data, signal)) as BodyStatus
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
      if (!valid(request.action)) {
        yield unusable(executionId)
        return
      }
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(COMMAND_MS + 60000)])
      let state = await receipt('execute', executionId, request, deadline)
      for (let wait = 150; state.status === 'running'; wait = Math.min(1000, wait * 1.5)) {
        yield { type: 'progress', executionId, message: 'Running in Docker' }
        await delay(wait, undefined, { signal: deadline })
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

import { sshTarget } from './registry.js'
export {
  sshTarget,
  BodyError,
  builtinBodies,
  validateBody,
  parseRegistry,
  listBodies,
  readRegistry,
  bodyInstalled,
  type BodyTarget,
} from './registry.js'
export type Managed = { body: Body; close(): Promise<void> }
export type DockerOptions = { scope: Binding; image?: string; exec?: boolean }
import { startSession } from './host.js'
export async function connectDocker(options: DockerOptions): Promise<Managed> {
  const scope = structuredClone(options.scope)
  const { dispatch, close } = await startSession({ ...options, scope })
  const body = await protocol(bindingKey(scope), async (method, id, data) =>
    dispatch({ version: 1, scope, method, id, data }),
  )
  return { body, close }
}
export { serveStdio } from './stdio.js'
import { pipe } from './ssh.js'
export async function connectSSH({
  scope: input,
  target,
  image,
  exec = false,
  agentSocket,
}: DockerOptions & { target: string; agentSocket?: string }): Promise<Managed> {
  if (!sshTarget(target)) throw Error('INVALID_SSH_TARGET')
  const { tenant, principal, session, workspace } = input
  const scope = { tenant, principal, session, workspace }
  const owner = bindingKey(scope)
  const { rpc, close } = pipe(target, scope, exec, image, agentSocket)
  try {
    const body = await protocol(owner, rpc)
    return { body, close }
  } catch {
    await close()
    throw Error('SSH_UNAVAILABLE')
  }
}
export { LocalBody, type LocalOptions } from './local.js'
