import { needsReview, type Binding } from '@friday/body'
import { scopeKey, type Action, type Body, type Scope } from '@friday/protocol'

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
type Access = {
  grant: BodyGrant
  body: Body
  active(): boolean
  decision(action: Action): 'deny' | 'approve' | 'review'
}
// No JSON representation can recreate the runtime capability or expose the worker.
const issued = new WeakMap<BodyGrant, Access>()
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
    issued.set(grant, { grant, body: broker, active, decision })
    return grant
  }
  return { issue }
}

export function bindAccess(grant: BodyGrant | null | undefined, scope: Scope) {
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
