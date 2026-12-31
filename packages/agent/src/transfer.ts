import {
  LocalBody,
  bodyInstalled,
  connectDocker,
  connectRemote,
  connectSSH,
  createLocalPolicy,
  listBodies,
  localPolicyActive,
  readLocalPolicy,
  readRegistry,
  saveLocalPolicy,
  settings,
  type Binding,
  type BodyTarget,
  type LocalPolicy,
  type Managed,
} from '@friday/body'
import type { Body } from '@friday/protocol'
import {
  combineBodyGrants,
  createBodyAuthority,
  type BodyCapability,
  type BodyGrant,
  type BodyGrantSet,
  type ConsentOptions,
} from './access.js'

export type { BodyTarget, LocalPolicy } from '@friday/body'
export interface BodyTransferStatus {
  name: string
  type: BodyTarget['type']
  // The destination for SSH and remote workers, for the owner only.
  target?: string
  // The host can disable a Body or its terminal regardless of the saved policy.
  available: boolean
  terminal: boolean
  // Only LocalBody works in a directory on this computer.
  root?: string
  // Null means the saved policy is unreadable. The Body stays closed until the owner transfers it again.
  policy: LocalPolicy | null
  active: boolean
}
// A connection may serve a scope fixed by its worker instead of the caller's.
export type OpenedBody = Managed & { scope?: Binding }
type Env = Record<string, string | undefined>
export interface BodyConnection {
  target: BodyTarget
  scope: Binding
  exec: boolean
  env: Env
}
export interface BodyTransferOptions {
  home: string
  root: string
  exec?: boolean
  enabled?: boolean
  env?: Env
  now?: () => number
  // For conversations without the owner. Every action on a Body that the agent does not own
  // then needs the owner's signature. See ownerReview.
  consent?: ConsentOptions
  open?: (connection: BodyConnection) => Promise<OpenedBody>
}

const tools = (exec: boolean): BodyCapability[] =>
  exec ? ['fs.write', 'fs.read', 'sandbox.exec'] : ['fs.write', 'fs.read']
// The model sees where work happens, never the address.
const places = {
  local: "The project directory on the owner's computer. Files persist.",
  docker: "A temporary container on the owner's computer. It can restart empty.",
  ssh: 'A temporary container on another host. It can restart empty.',
  remote: 'A temporary container behind a remote worker. It can restart empty.',
}

// A private Body belongs to its recipient. Otherwise the user stays the owner.
export function transferOwner(policy: LocalPolicy, recipient: Binding): Binding {
  return {
    ...recipient,
    principal: policy.relationship === 'private' ? recipient.principal : 'user',
  }
}
export function issueTransfer(
  body: Body,
  policy: LocalPolicy,
  recipient: Binding,
  {
    exec,
    trust,
    now,
    consent,
  }: { exec: boolean; trust?: boolean; now?: () => number; consent?: ConsentOptions },
): BodyGrant {
  if (policy.relationship === 'none') throw Error('INVALID_BODY_GRANT')
  // Someone else is speaking, so the defaults for a present owner are too wide.
  const absent = consent && policy.relationship !== 'private'
  return createBodyAuthority(body, transferOwner(policy, recipient), now, consent).issue({
    ...policy,
    principal: recipient.principal,
    session: recipient.session,
    capabilities: tools(exec),
    approval: trust ? 'automatic' : absent ? 'always' : undefined,
  })
}

export async function openTarget({
  target,
  scope,
  exec,
  env,
}: BodyConnection): Promise<OpenedBody> {
  const { type, image } = target
  if (type === 'ssh')
    return connectSSH({
      scope,
      target: target.target!,
      image,
      exec,
      agentSocket: env.SSH_AUTH_SOCK,
    })
  if (type === 'docker') return connectDocker({ scope, image, exec })
  const auth = settings(env)
  const body = await connectRemote({ ...auth, url: env.FRIDAY_BODY_URL! })
  return { body, scope: auth.scope, close: async () => {} }
}

// Connect on first use, so an unreachable Body never delays or stops a conversation.
// A failed connection is dropped and the next call opens a fresh one.
export function deferBody(name: string, exec: boolean, open: () => Promise<OpenedBody>): Managed {
  let opening: Promise<OpenedBody> | undefined
  let current: OpenedBody | undefined
  async function drop() {
    const last = opening
    opening = current = undefined
    try {
      await (await last)?.close()
    } catch {
      // The connection may already be gone.
    }
  }
  async function connect() {
    try {
      return (current = await (opening ??= open()))
    } catch {
      opening = undefined
    }
  }
  const body: Body = {
    id: name + '@1:' + crypto.randomUUID(),
    capabilities: async () => tools(exec),
    async *execute(request, signal) {
      const { executionId } = request
      const link = await connect()
      if (!link)
        yield {
          type: 'failed',
          executionId,
          retryable: false,
          outcome: 'not_applied',
          code: 'UNAVAILABLE',
        }
      else {
        signal.throwIfAborted()
        const scope = { ...(link.scope ?? request.scope), run: request.scope.run }
        let healthy = false
        try {
          const call = { ...request, scope, bodyId: link.body.id }
          for await (const event of link.body.execute(call, signal)) {
            // A call that never ran says nothing about the connection.
            healthy = event.type !== 'failed' || event.outcome === 'not_applied'
            yield event
          }
        } finally {
          if (!healthy) void drop()
        }
      }
    },
    async cancel(id) {
      await current?.body.cancel(id)
    },
    inspect: async (id) =>
      current?.body.inspect(id) ?? { status: 'unknown' as const, executionId: id },
  }
  // The owner's grant is revoked first, so nothing can reopen a closed connection.
  return { body, close: drop }
}

// The owner's interface to every Body of an agent. Clients name a recipient, a Body and
// a relationship. Persistence, expiry, grants and revocation stay here.
// Never expose this to a model.
export function bodyTransfers({
  home,
  root,
  exec = true,
  enabled = true,
  env = {},
  now = Date.now,
  consent,
  open = openTarget,
}: BodyTransferOptions) {
  const targets = () => listBodies(readRegistry(home), env)
  const terminal = ({ type }: BodyTarget) =>
    type === 'local' ? exec : env.FRIDAY_BODY_EXEC === '1'
  function find(name: string) {
    const target = targets().find((item) => item.name === name)
    if (!target) throw Error('BODY_NOT_FOUND')
    return target
  }
  function status(target: BodyTarget, being?: string): BodyTransferStatus {
    let policy: LocalPolicy | null = null
    try {
      policy = readLocalPolicy(home, being, target)
    } catch {
      // Report the unreadable policy so the owner can replace it.
    }
    const available = enabled && bodyInstalled(target)
    return {
      name: target.name,
      type: target.type,
      target: target.target,
      available,
      terminal: terminal(target),
      root: target.type === 'local' ? root : undefined,
      policy,
      active: available && policy !== null && localPolicyActive(policy, now()),
    }
  }
  const list = (being?: string) => targets().map((target) => status(target, being))
  const inspect = (being?: string, body = 'local') => status(find(body), being)
  function transfer(
    being: string | undefined,
    relationship: unknown,
    hours?: unknown,
    body = 'local',
  ) {
    const target = find(body)
    saveLocalPolicy(home, createLocalPolicy(relationship, hours, now()), being, target)
    return status(target, being)
  }

  // One recipient's live connections. Each call for a grant follows the latest transfers.
  function connect(being: string, recipient: Omit<Binding, 'session'>, trust = false) {
    type Link = Managed & { key: string; grant: BodyGrant }
    const links = new Map<string, Link>()
    let combined: BodyGrantSet | undefined
    const active = () => (enabled ? list(being).filter((item) => item.active) : [])
    async function drop(name: string) {
      const link = links.get(name)!
      links.delete(name)
      combined = undefined
      link.grant.revoke()
      await link.close()
    }
    function attach(target: BodyTarget, policy: LocalPolicy, session: string): Omit<Link, 'key'> {
      const scope = { ...recipient, session }
      const owner = transferOwner(policy, scope)
      const allowed = terminal(target)
      let managed: Managed
      if (target.type === 'local') {
        const body = new LocalBody({ scope: owner, root, exec: allowed })
        managed = { body, close: () => body.close() }
      } else
        managed = deferBody(target.name, allowed, () =>
          open({ target, scope: owner, exec: allowed, env }),
        )
      return {
        ...managed,
        grant: issueTransfer(managed.body, policy, scope, { exec: allowed, trust, now, consent }),
      }
    }
    function grant(session: string): BodyGrant | BodyGrantSet | undefined {
      const wanted = new Map<string, { target: BodyTarget; policy: LocalPolicy; key: string }>()
      for (const target of enabled ? targets() : []) {
        const policy = readLocalPolicy(home, being, target)
        if (localPolicyActive(policy, now()) && bodyInstalled(target))
          wanted.set(target.name, {
            target,
            policy,
            key: JSON.stringify([session, policy, target]),
          })
      }
      for (const [name, { key }] of links) if (wanted.get(name)?.key !== key) void drop(name)
      for (const [name, { target, policy, key }] of wanted)
        if (!links.has(name)) {
          links.set(name, { ...attach(target, policy, session), key })
          combined = undefined
        }
      // With LocalBody alone the tools keep their plain arguments.
      if (links.size === 1 && links.has('local')) return links.get('local')!.grant
      if (!links.size) return
      return (combined ??= combineBodyGrants(
        [...wanted.values()].map(({ target: { name, type } }) => ({
          name,
          description: places[type],
          grant: links.get(name)!.grant,
        })),
      ))
    }
    return {
      active,
      grant,
      async release() {
        await Promise.all([...links.keys()].map(drop))
      },
      capabilities(): BodyCapability[] {
        return tools(true).filter((name) =>
          active().some((item) => tools(item.terminal).includes(name)),
        )
      },
    }
  }
  return { list, inspect, transfer, connect }
}
export type BodyTransfers = ReturnType<typeof bodyTransfers>
