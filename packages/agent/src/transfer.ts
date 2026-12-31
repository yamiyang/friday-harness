import {
  LocalBody,
  createLocalPolicy,
  localPolicyActive,
  readLocalPolicy,
  saveLocalPolicy,
  type Binding,
  type LocalPolicy,
} from '@friday/body'
import type { Body } from '@friday/protocol'
import { createBodyAuthority, type BodyCapability, type BodyGrant } from './access.js'

export type { LocalPolicy } from '@friday/body'
export interface BodyTransferStatus {
  // The host can disable the Body or its terminal regardless of the saved policy.
  available: boolean
  terminal: boolean
  root: string
  // Null means the saved policy is unreadable. The Body stays closed until the owner transfers it again.
  policy: LocalPolicy | null
  active: boolean
}
export interface LocalTransferOptions {
  home: string
  root: string
  exec?: boolean
  enabled?: boolean
  now?: () => number
}

const tools = (exec: boolean): BodyCapability[] =>
  exec ? ['fs.write', 'fs.read', 'sandbox.exec'] : ['fs.write', 'fs.read']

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
  { exec, trust, now }: { exec: boolean; trust?: boolean; now?: () => number },
): BodyGrant {
  return createBodyAuthority(body, transferOwner(policy, recipient), now).issue({
    ...policy,
    principal: recipient.principal,
    session: recipient.session,
    capabilities: tools(exec),
    approval: trust ? 'automatic' : undefined,
  })
}

// The owner's interface to LocalBody. Clients name a recipient and a relationship.
// Persistence, expiry, grants and revocation stay here. Never expose this to a model.
export function localBodyTransfers({
  home,
  root,
  exec = true,
  enabled = true,
  now = Date.now,
}: LocalTransferOptions) {
  function inspect(name?: string): BodyTransferStatus {
    let policy: LocalPolicy | null = null
    try {
      policy = readLocalPolicy(home, name)
    } catch {
      // Report the unreadable policy so the owner can replace it.
    }
    return {
      available: enabled,
      terminal: exec,
      root,
      policy,
      active: enabled && policy !== null && localPolicyActive(policy, now()),
    }
  }
  function transfer(name: string | undefined, relationship: unknown, hours?: unknown) {
    saveLocalPolicy(home, createLocalPolicy(relationship, hours, now()), name)
    return inspect(name)
  }
  // One recipient's live connection. Each call for a grant follows the latest transfer.
  function connect(name: string, recipient: Omit<Binding, 'session'>, trust = false) {
    let current: { body: LocalBody; grant: BodyGrant; key: string } | undefined
    function release() {
      if (!current) return
      current.grant.revoke()
      void current.body.close()
      current = undefined
    }
    function policy(): LocalPolicy | undefined {
      if (!enabled) return
      const saved = readLocalPolicy(home, name)
      return localPolicyActive(saved, now()) ? saved : undefined
    }
    function grant(session: string): BodyGrant | undefined {
      const saved = policy()
      const key = JSON.stringify([session, saved])
      if (current?.key === key) return current.grant
      release()
      if (!saved) return
      const scope = { ...recipient, session }
      const body = new LocalBody({ scope: transferOwner(saved, scope), root, exec })
      current = { body, key, grant: issueTransfer(body, saved, scope, { exec, trust, now }) }
      return current.grant
    }
    return {
      policy,
      grant,
      release,
      capabilities: () => (inspect(name).active ? tools(exec) : []),
    }
  }
  return { inspect, transfer, connect }
}
export type LocalBodyTransfers = ReturnType<typeof localBodyTransfers>
