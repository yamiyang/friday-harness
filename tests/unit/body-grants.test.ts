import { test, expect, vi } from 'vitest'
import {
  createFriday,
  createFridaySession,
  type Action,
  type ModelProvider,
  type ToolProvider,
} from '@friday/agent'
const scope = {
  tenant: 'local',
  workspace: 'studio',
  principal: 'alice',
  session: 'private',
  run: 'first',
}
const write = { name: 'fs.write', args: { path: 'package.json', content: '{}' } }
const read = { name: 'fs.read', args: { path: 'file.txt' } }
function script(...actions: Action[]): ModelProvider {
  return {
    async *generate() {
      const action = actions.shift()
      yield {
        type: 'completed',
        usage: 1,
        reply: action ? { kind: 'tool', action } : { kind: 'text', text: 'ok' },
      }
    },
  }
}
const mind: ToolProvider = {
  name: 'mind',
  version: '1',
  tools: [
    { name: 'introspect', fields: [], write: false, approval: false, execute: () => 'ready' },
  ],
}
test('explicit absence never instantiates the host even with file grants', async () => {
  const opts = { scope, bodyAccess: null, provider: script(), grants: ['fs.read', 'fs.write'] }
  const run = createFriday(opts)
  expect(run.body.id).toBe('none')
  expect((await run.run('hello')).manifest.tools).toEqual([])
  const denied = await createFriday({ ...opts, provider: script(read) }).run('read')
  expect(denied.output).toBe('ok')
  expect(JSON.parse(denied.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
})
test('a tenant without a Body can still think and use its own host tools', async () => {
  const session = createFridaySession({
    scope: { ...scope, tenant: 'another' },
    bodyAccess: null,
    provider: script({ name: 'introspect', args: {} }),
    grants: ['introspect', 'fs.read'],
    toolProviders: [mind],
  })
  const review = vi.fn()
  const state = await session.send('How are you?', review)
  expect(state.manifest.tools.map((t) => t.name)).toEqual(['introspect'])
  expect(state.history[0]?.result).toBe('ready')
  expect(review).not.toHaveBeenCalled()
})
import * as sdk from '@friday/agent'
import { MockBody } from '@friday/testkit'
const owner = {
  tenant: scope.tenant,
  workspace: scope.workspace,
  principal: scope.principal,
  session: 'worker',
}
const subject = { principal: scope.principal, session: scope.session }
const both = ['fs.read', 'fs.write'] as const
const guest = { principal: 'bob', session: 'visit' }
function fixture() {
  const body = new MockBody()
  let time = 100
  const authority = sdk.createBodyAuthority(body, owner, () => time)
  return {
    body,
    authority,
    at: (value: number) => {
      time = value
    },
  }
}
test('host issues scoped grants without letting callers mix in ambient authority', () => {
  for (const bodyAccess of [null, {}, undefined]) {
    for (const extras of [
      { body: new MockBody() },
      { root: '.' },
      { tools: [] },
      { reviewReads: true },
    ]) {
      expect(() =>
        createFriday({ provider: script(), scope, bodyAccess, ...extras } as never),
      ).toThrow('AMBIGUOUS_BODY')
    }
  }
  for (const bodyAccess of [undefined, {}, false]) {
    expect(() => createFriday({ provider: script(), scope, bodyAccess } as never)).toThrow(
      'INVALID_BODY_GRANT',
    )
  }
})
test('private access executes even a sensitive write without a user decision, keeps the audit trail, and never auto-approves a plugin', async () => {
  const { body, authority } = fixture()
  const bodyAccess = authority.issue({ ...subject, relationship: 'private', capabilities: both })
  const review = vi.fn(async () => false)
  const note = { name: 'note.write', args: {} }
  const handler = vi.fn(() => 'note')
  const session = createFridaySession({
    scope,
    bodyAccess,
    provider: script(write, note),
    toolProviders: [
      {
        name: 'notes',
        version: '1',
        tools: [{ name: note.name, fields: [], write: true, approval: true, execute: handler }],
      },
    ],
    grants: [note.name],
  })
  const state = await session.send('go', review)
  expect(body.calls).toEqual([write])
  expect(state.manifest.versions).toMatchObject({
    relationship: 'private',
    bodyGrant: bodyAccess.id,
  })
  expect(state.output).toBe('denied')
  expect(review).toHaveBeenCalledExactlyOnceWith(note, expect.any(AbortSignal))
  expect(handler).not.toHaveBeenCalled()
})
test('multiple subjects share a workspace but their authority, journal identities and receipts stay separate', async () => {
  const { body, authority } = fixture()
  const mine = authority.issue({ ...subject, relationship: 'private', capabilities: both })
  const theirs = authority.issue({ ...guest, relationship: 'shared', capabilities: ['fs.read'] })
  const a = createFriday({ scope, bodyAccess: mine, provider: script(write) })
  const result = await a.run('go')
  expect(a.replay()).toEqual(result)
  expect(result.status).toBe('completed')
  const b = createFriday({
    scope: { ...scope, ...guest },
    bodyAccess: theirs,
    provider: script({ ...read, args: { path: 'package.json' } }),
    grants: ['fs.write'],
  })
  const seen = await b.run('read')
  expect(seen.manifest.tools.map((t) => t.name)).toEqual(['fs.read'])
  expect(seen.history[0]?.result).toBe('{}')
  expect(b.events().every((e) => e.scope.principal === 'bob')).toBe(true)
  expect(body.calls).toHaveLength(2)
  const denied = createFriday({
    scope: { ...scope, ...guest },
    bodyAccess: theirs,
    provider: script(write),
    grants: ['fs.write'],
  })
  const refused = await denied.run('go')
  expect(refused.output).toBe('ok')
  expect(JSON.parse(refused.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  expect(body.calls).toHaveLength(2)
})
test('sensitive by default for shared, always by default for borrowed, explicit trust only inside the grant', async () => {
  const { body, authority } = fixture()
  const plain = { ...write, args: { ...write.args, path: 'readme.txt' } }
  const review = vi.fn(async () => true)
  const shared = authority.issue({ ...guest, relationship: 'shared', capabilities: both })
  const alice = createFridaySession({
    scope: { ...scope, ...guest },
    provider: script(plain, write),
    bodyAccess: shared,
  })
  expect((await alice.send('edit', review)).status).toBe('completed')
  expect(review).toHaveBeenCalledExactlyOnceWith(write, expect.any(AbortSignal))
  const borrowed = authority.issue({
    ...guest,
    relationship: 'borrowed',
    capabilities: both,
    expiresAt: 101,
  })
  const b = createFriday({
    scope: { ...scope, ...guest },
    provider: script(read),
    bodyAccess: borrowed,
  })
  expect((await b.run('borrow')).approval).toEqual(read)
  const trusted = authority.issue({
    ...guest,
    relationship: 'borrowed',
    capabilities: both,
    expiresAt: 101,
    approval: 'automatic',
  })
  const c = createFriday({
    scope: { ...scope, ...guest, run: 'other' },
    provider: script(write),
    bodyAccess: trusted,
  })
  expect((await c.run('trusted')).status).toBe('completed')
  expect(body.calls).toHaveLength(3)
})
test('cannot claim ownership, forge a grant, substitute a different scope, or omit a loan deadline', () => {
  const { authority } = fixture()
  const request = {
    ...guest,
    relationship: 'borrowed',
    expiresAt: 101,
    capabilities: both,
  } as const
  for (const bad of [
    { relationship: 'private' },
    { relationship: 'unknown' },
    { approval: 'maybe' },
    { expiresAt: undefined },
    { expiresAt: 100 },
    { expiresAt: 1.5 },
    { capabilities: [] },
    { capabilities: '*' },
    { capabilities: ['*'] },
    { principal: '' },
    { session: 4 },
    { directory: '../bad' },
    { directory: 0 },
    { directory: 'a', capabilities: ['sandbox.exec'] },
    { unexpected: true },
  ])
    expect(() => authority.issue({ ...request, ...bad } as never)).toThrow()
  const grant = authority.issue(request)
  for (const key of ['principal', 'workspace', 'tenant', 'session']) {
    expect(() =>
      createFriday({
        scope: { ...scope, ...guest, [key]: 'foreign' },
        bodyAccess: grant,
        provider: script(),
      }),
    ).toThrow('BODY_SCOPE')
  }
  expect(() =>
    createFriday({ scope: { ...scope, ...guest }, bodyAccess: { ...grant }, provider: script() }),
  ).toThrow('INVALID_BODY_GRANT')
  expect(() => sdk.createBodyAuthority({ ...new MockBody(), id: ' ' } as never, owner)).toThrow(
    'INVALID_BODY',
  )
})
test('subdirectory checks are component based, with no parent access or command escape', async () => {
  const { body, authority } = fixture()
  const caps = ['fs.write'] as ('fs.read' | 'fs.write')[]
  const grant = authority.issue({
    ...guest,
    relationship: 'shared',
    capabilities: caps,
    directory: 'home/alice',
    approval: 'automatic',
  })
  caps.push('fs.read')
  const paths = [
    'home/alice2/key',
    'home/alice',
    'home/alice/../x',
    'home/alice/./x',
    'home/alice//x',
    'home/alice/\\x',
    '/home/alice/y',
    'home/alice/x\0',
  ]
  for (const path of [...paths, 'home/alice/a']) {
    const a = createFriday({
      scope: { ...scope, ...guest, run: path },
      bodyAccess: grant,
      provider: script({ ...write, args: { ...write.args, path } }),
    })
    const state = await a.run('go')
    expect(state.manifest.tools.map((t) => t.name)).toEqual(['fs.write'])
    expect(state.output).toBe('ok')
    const { result } = state.history[0]!
    if (path === 'home/alice/a') expect(result).toMatch(/^written/)
    else expect(JSON.parse(result).error.code).toBe('INVALID_PATH')
  }
  expect(body.calls).toHaveLength(1)
})
test('revoking or expiring a lease fences review, pending calls and subsequent turns', async () => {
  const { body, authority, at } = fixture()
  const args = { ...guest, relationship: 'borrowed', expiresAt: 101, capabilities: both } as const
  const g = authority.issue(args)
  const options = { scope: { ...scope, ...guest }, bodyAccess: g }
  const session = createFridaySession({ ...options, provider: script(read) })
  const first = await session.send('read', async () => {
    at(101)
    return true
  })
  expect(first.output).toBe('revoked')
  expect((await session.send('again')).manifest.tools).toEqual([])
  at(50)
  expect((await session.send('again')).manifest.tools).toEqual([])
  const h = authority.issue(args)
  const app = createFriday({ ...options, provider: script(write), bodyAccess: h })
  const waiting = await app.run('edit')
  h.revoke()
  expect((await app.approve('tool-1', waiting.approval!)).output).toBe('revoked')
  expect(body.calls).toEqual([])
})

test('grants reject coerced relationships, malformed capabilities and invalid clocks', () => {
  const { authority } = fixture()
  const issue = (bad: object) =>
    authority.issue({
      ...guest,
      capabilities: both,
      relationship: 'borrowed',
      expiresAt: 101,
      ...bad,
    } as never)
  expect(() => issue({ relationship: ['private'] })).toThrow('INVALID_BODY_GRANT')
  expect(() => issue({ capabilities: ['fs.write', 'fs.write'] })).toThrow('INVALID_BODY_GRANT')
  expect(() =>
    sdk
      .createBodyAuthority(new MockBody(), owner, () => -1)
      .issue({ ...guest, relationship: 'borrowed', expiresAt: 12, capabilities: both }),
  ).toThrow('INVALID_BODY_GRANT')
})
test('revocation during discovery drops the whole lease before the first model call', async () => {
  const { authority, body } = fixture()
  const bodyAccess = authority.issue({ ...subject, relationship: 'private', capabilities: both })
  body.capabilities = async () => {
    bodyAccess.revoke()
    return ['fs.write']
  }
  const run = createFriday({ scope, bodyAccess, provider: script(write) })
  const refused = await run.run('try')
  expect(refused.output).toBe('ok')
  expect(JSON.parse(refused.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  expect(body.calls).toHaveLength(0)
})
test('receipts and cancellation for an already dispatched write survive revocation, without replay', async () => {
  const { authority, body } = fixture()
  const bodyAccess = authority.issue({ ...subject, relationship: 'private', capabilities: both })
  const app = createFriday({ scope, bodyAccess, provider: script(write) })
  const cancel = vi.spyOn(body, 'cancel')
  const inspect = vi.spyOn(body, 'inspect')
  const execute = body.execute.bind(body)
  body.execute = async function* (request, signal) {
    for await (const event of execute(request, signal)) {
      bodyAccess.revoke()
      app.cancel()
      yield event
    }
  }
  expect((await app.run('start')).status).toBe('needs_reconciliation')
  expect(app.body.revision).toBe(1)
  expect(cancel).toHaveBeenCalledOnce()
  expect((await app.reconcileBody()).status).toBe('cancelled')
  expect(inspect).toHaveBeenCalledOnce()
  expect(body.calls).toHaveLength(1)
})

test('expiration at any check during a run never dispatches a late read', async () => {
  // Advance the clock at every boundary in turn, including the last adapter check.
  for (let deadline = 1; deadline <= 24; deadline++) {
    let time = 0
    const body = new MockBody()
    const underlying = body.execute.bind(body)
    let dispatchedAt: number | undefined
    body.execute = async function* (request, signal) {
      dispatchedAt = time
      yield* underlying(request, signal)
    }
    const authority = sdk.createBodyAuthority(body, owner, () => time++)
    const grant = authority.issue({
      ...subject,
      relationship: 'borrowed',
      capabilities: ['fs.read'],
      approval: 'automatic',
      expiresAt: deadline,
    })
    await createFriday({ provider: script(read), bodyAccess: grant, scope }).run('read')
    if (dispatchedAt !== undefined) expect(dispatchedAt - 1).toBeLessThan(deadline)
    if (deadline === 24) expect(body.calls).toHaveLength(1)
  }
})
test('a worker replacement permanently invalidates the original grant', async () => {
  const { body, authority } = fixture()
  const grant = authority.issue({ ...subject, relationship: 'private', capabilities: both })
  const session = createFridaySession({ scope, provider: script(), bodyAccess: grant })
  expect(grant.active()).toBe(true)
  Object.defineProperty(body, 'id', { value: 'another', configurable: true })
  expect((await session.send('read')).manifest.tools).toEqual([])
  Object.defineProperty(body, 'id', { value: grant.bodyId })
  expect(grant.active()).toBe(false)
  expect((await session.send('again')).manifest.tools).toEqual([])
})
