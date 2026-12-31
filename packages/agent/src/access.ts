import { needsReview, type Binding } from '@friday/body'
import { digest, scopeKey, type Action, type Body, type Scope } from '@friday/protocol'

export type BodyCapability = 'fs.read' | 'fs.write' | 'sandbox.exec'
export type BodyApproval = 'automatic' | 'sensitive' | 'always'
export type BodyPermission = {
  principal: string
  session: string
  capabilities: readonly BodyCapability[]
  directory?: string
  approval?: BodyApproval
} & (
  | { relationship: 'private' | 'shared'; expiresAt?: number }
  | { relationship: 'borrowed'; expiresAt: number }
)

export type BodyGrant = Readonly<
  Binding & {
    id: string
    bodyId: string
    relationship: BodyPermission['relationship']
    capabilities: readonly BodyCapability[]
    approval: BodyApproval
    directory?: string
    expiresAt?: number
    active(): boolean
    revoke(): void
  }
>

const capabilities = ['fs.read', 'fs.write', 'sandbox.exec']
const defaults = { private: 'automatic', shared: 'sensitive', borrowed: 'always' } as const
const fields = [
  'principal',
  'session',
  'capabilities',
  'relationship',
  'directory',
  'approval',
  'expiresAt',
]
function relative(path: string) {
  return !/[\\\x00-\x1f]/.test(path) && path.split('/').every((p) => p && p !== '.' && p !== '..')
}
// Several Bodies lent to one agent. Each keeps its own relationship and approval.
export type BodyGrantSet = Readonly<
  Binding & {
    id: string
    bodyId: string
    capabilities: readonly BodyCapability[]
    grants: Readonly<Record<string, BodyGrant>>
    active(): boolean
    revoke(): void
  }
>
export interface NamedGrant {
  name: string
  // Shown to the model. Keep addresses and credentials out of it.
  description: string
  grant: BodyGrant
}
type Access = {
  grant: BodyGrant | BodyGrantSet
  relationship: string
  approval: string
  // How the model chooses between Bodies. Absent when there is only one.
  choices?: string
  body: Body
  active(): boolean
  decision(action: Action): 'deny' | 'approve' | 'review'
}
// No JSON representation can recreate the runtime capability or expose the worker.
const issued = new WeakMap<BodyGrant | BodyGrantSet, Access>()
export function createBodyAuthority(body: Body, owner: Binding, now: () => number = Date.now) {
  const { tenant, workspace, principal, session } = owner
  const worker = { tenant, workspace, principal, session }
  scopeKey({ ...worker, run: 'binding' })
  const bodyId = body.id
  if (typeof bodyId !== 'string' || !bodyId.trim()) throw Error('INVALID_BODY')

  function issue(permission: BodyPermission): BodyGrant {
    const { relationship, capabilities: names, directory, expiresAt } = permission
    const subject = {
      tenant,
      workspace,
      principal: permission.principal,
      session: permission.session,
    }
    scopeKey({ ...subject, run: 'binding' })
    const approval =
      permission.approval === undefined ? defaults[relationship] : permission.approval
    if (
      Object.keys(permission).some((k) => !fields.includes(k)) ||
      typeof relationship !== 'string' ||
      !Object.hasOwn(defaults, relationship) ||
      (relationship === 'private' && subject.principal !== principal) ||
      !Object.values(defaults).includes(approval) ||
      !Array.isArray(names) ||
      !names.length ||
      new Set(names).size !== names.length ||
      ![...names].every((n) => capabilities.includes(n)) ||
      (directory !== undefined &&
        (typeof directory !== 'string' ||
          !relative(directory) ||
          names.includes('sandbox.exec'))) ||
      (relationship === 'borrowed' && expiresAt === undefined) ||
      (expiresAt !== undefined && !Number.isSafeInteger(expiresAt))
    )
      throw Error('INVALID_BODY_GRANT')
    let revoked = false
    const grant: BodyGrant = Object.freeze({
      ...subject,
      id: crypto.randomUUID(),
      bodyId,
      relationship,
      approval,
      directory,
      expiresAt,
      capabilities: Object.freeze([...new Set(names)]),
      active,
      revoke() {
        revoked = true
      },
    })
    function active() {
      if (body.id !== bodyId) revoked = true
      if (expiresAt !== undefined) {
        const time = now()
        if (!Number.isSafeInteger(time) || time < 0 || time >= expiresAt) revoked = true
      }
      return !revoked
    }
    if (!active()) throw Error('INVALID_BODY_GRANT')
    function decision(action: Action) {
      const path = action.args.path!
      if (
        !active() ||
        !grant.capabilities.some((n) => n === action.name) ||
        (action.name !== 'sandbox.exec' &&
          (!relative(path) || (directory !== undefined && !path.startsWith(directory + '/'))))
      )
        return 'deny'
      if (approval === 'always' || (approval === 'sensitive' && needsReview(action)))
        return 'review'
      return 'approve'
    }
    // The existing adapter owns a single transport session. The caller's scope
    // remains in the journal and the operation key, never supplied by the model.
    const broker: Body = {
      id: bodyId,
      get revision() {
        return body.revision
      },
      async capabilities(scope) {
        if (!active()) return []
        const tools = await body.capabilities({ ...worker, run: scope.run })
        return active() ? tools.filter((name) => grant.capabilities.some((n) => n === name)) : []
      },
      async *execute(request, signal) {
        if (decision(request.action) === 'deny') throw Error('BODY_ACCESS_DENIED')
        yield* body.execute({ ...request, scope: { ...worker, run: request.scope.run } }, signal)
      },
      cancel: (id) => body.cancel(id),
      inspect: (id) => body.inspect(id),
    }
    issued.set(grant, { grant, relationship, approval, body: broker, active, decision })
    return grant
  }
  return { issue }
}

// One tool call names one Body. Everything else follows that Body's own grant.
export function combineBodyGrants(members: readonly NamedGrant[]): BodyGrantSet {
  const table = new Map(members.map((item) => [item.name, issued.get(item.grant)]))
  const first = members[0]?.grant
  if (
    !first ||
    table.size !== members.length ||
    members.some(
      ({ name, description, grant }) =>
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) ||
        typeof description !== 'string' ||
        table.get(name)?.grant !== grant ||
        grant.tenant !== first.tenant ||
        grant.workspace !== first.workspace ||
        grant.principal !== first.principal ||
        grant.session !== first.session,
    )
  )
    throw Error('INVALID_BODY_GRANT')
  const bodies = table as Map<string, Access>
  const bodyId = 'bodies@1:' + digest(members.map(({ name, grant }) => [name, grant.id]))
  const { tenant, workspace, principal, session } = first
  const set: BodyGrantSet = Object.freeze({
    tenant,
    workspace,
    principal,
    session,
    id: crypto.randomUUID(),
    bodyId,
    capabilities: Object.freeze([...new Set(members.flatMap((m) => m.grant.capabilities))]),
    grants: Object.freeze(Object.fromEntries(members.map((m) => [m.name, m.grant]))),
    active: () => members.some((m) => m.grant.active()),
    revoke() {
      for (const { grant } of members) grant.revoke()
    },
  })
  function route({ name, args, ...rest }: Action) {
    const { body = '', ...own } = args
    const access = bodies.get(body)
    const code = !access
      ? ('INVALID_ARGUMENTS' as const)
      : access.active() && access.grant.capabilities.some((n) => n === name)
        ? undefined
        : ('UNAVAILABLE' as const)
    return { access: access!, code, action: { ...rest, name, args: own } }
  }
  // The runtime only cancels or inspects calls it has already dispatched here.
  const running = new Map<string, Body>()
  const broker: Body = {
    id: bodyId,
    async capabilities(scope) {
      const names = await Promise.all([...bodies.values()].map((a) => a.body.capabilities(scope)))
      return [...new Set(names.flat())]
    },
    async *execute(request, signal) {
      const { access, code, action } = route(request.action)
      const { executionId } = request
      if (code)
        yield { type: 'failed', executionId, retryable: false, outcome: 'not_applied', code }
      else {
        running.set(executionId, access.body)
        yield* access.body.execute({ ...request, bodyId: access.body.id, action }, signal)
      }
    },
    async cancel(id) {
      await running.get(id)!.cancel(id)
    },
    inspect: (id) => running.get(id)!.inspect(id),
  }
  const summary = (key: 'relationship' | 'approval') =>
    [...bodies].map(([name, access]) => name + ':' + access[key]).join(' ')
  issued.set(set, {
    grant: set,
    relationship: summary('relationship'),
    approval: summary('approval'),
    choices:
      'Set body to one of these names. ' +
      members.map((m) => m.name + ': ' + m.description).join(' '),
    body: broker,
    active: set.active,
    decision(call) {
      const { access, code, action } = route(call)
      // Nothing runs for an unusable choice. The model gets an error and can correct it.
      return code ? 'approve' : access.decision(action)
    },
  })
  return set
}

export function bindAccess(grant: BodyGrant | BodyGrantSet | null | undefined, scope: Scope) {
  if (grant === null) return
  const access = issued.get(grant!)
  if (!access) throw Error('INVALID_BODY_GRANT')
  const g = access.grant
  if (
    scope.tenant !== g.tenant ||
    scope.workspace !== g.workspace ||
    scope.principal !== g.principal ||
    scope.session !== g.session
  )
    throw Error('BODY_SCOPE')
  return access
}
