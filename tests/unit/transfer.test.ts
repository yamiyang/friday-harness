import { afterEach, expect, test, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import {
  bodyTransfers,
  combineBodyGrants,
  createFriday,
  issueTransfer,
  type Action,
  type BodyGrant,
  type BodyGrantSet,
  type BodyTransferOptions,
} from '@friday/agent'
import { MockBody } from '@friday/testkit'

const spawned = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn: spawned, execFile: spawned }))
const installed = vi.hoisted(() => ({ docker: true, ssh: true }) as Record<string, boolean>)
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync: (path: string | URL, encoding?: 'utf8') =>
      String(path).endsWith('worker.mjs') ? Buffer.from('worker') : fs.readFileSync(path, encoding),
    existsSync: (path: string) =>
      installed[/^\/(?:usr\/local\/|usr\/)?bin\/(docker|ssh)$/.exec(path)?.[1] ?? ''] ??
      fs.existsSync(path),
  }
})

const homes: string[] = []
afterEach(() => {
  vi.unstubAllGlobals()
  spawned.mockReset()
  Object.assign(installed, { docker: true, ssh: true })
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function setup(options: Partial<BodyTransferOptions> = {}) {
  const home = mkdtempSync('.transfer-')
  homes.push(home)
  const root = home + '/project'
  mkdirSync(root)
  const clock = { time: 1000 }
  const open = (extra = options) => bodyTransfers({ home, root, now: () => clock.time, ...extra })
  return { home, root, clock, open, bodies: open() }
}
const river = { tenant: 'local', workspace: 'cwd', principal: 'river' }
const edit: Action = { name: 'fs.write', args: { path: 'package.json', content: '{}' } }
const look: Action = { name: 'fs.read', args: { path: 'package.json' } }
function turn(grant: BodyGrant | BodyGrantSet, ...actions: Action[]) {
  const replies = [...actions]
  return createFriday({
    scope: { ...river, session: grant.session, run: crypto.randomUUID() },
    bodyAccess: grant,
    provider: {
      async *generate() {
        const next = replies.shift()
        yield {
          type: 'completed' as const,
          usage: 1,
          reply: next
            ? { kind: 'tool' as const, action: next }
            : { kind: 'text' as const, text: 'ok' },
        }
      },
    },
  }).run('go')
}

test('a transfer decides what one agent may do and survives a restart', async () => {
  const { bodies, open, root } = setup()
  expect(bodies.inspect('River')).toEqual({
    name: 'local',
    type: 'local',
    available: true,
    terminal: true,
    root,
    policy: { relationship: 'shared' },
    active: true,
  })
  const link = bodies.connect('River', river)
  const shared = link.grant('one')!
  expect(link.grant('one')).toBe(shared)
  expect((await turn(shared, edit)).approval).toEqual(edit)

  expect(bodies.transfer('River', 'private').policy).toEqual({ relationship: 'private' })
  const full = link.grant('one')!
  expect(shared.active()).toBe(false)
  expect((await turn(full, edit)).status).toBe('completed')
  expect(readFileSync(root + '/package.json', 'utf8')).toBe('{}')

  bodies.transfer('River', 'borrowed', 2)
  const lease = link.grant('one')!
  expect(full.active()).toBe(false)
  expect((await turn(lease, look)).approval).toEqual(look)
  expect(open().inspect('River').policy).toEqual({ relationship: 'borrowed', expiresAt: 7201000 })
  expect(bodies.inspect('Alex').policy).toEqual({ relationship: 'shared' })
  expect(bodies.inspect().policy).toEqual({ relationship: 'shared' })
})
test('a lease ends by itself and never becomes shared access', () => {
  const { bodies, clock } = setup()
  bodies.transfer('River', 'borrowed', 1)
  const link = bodies.connect('River', river)
  const grant = link.grant('one')!
  expect(link.capabilities()).toContain('fs.write')
  clock.time += 3600000
  expect(grant.active()).toBe(false)
  expect(link.grant('one')).toBeUndefined()
  expect(link.active()).toEqual([])
  expect(link.capabilities()).toEqual([])
  expect(bodies.inspect('River')).toMatchObject({ active: false, available: true })
})
test('a new session or a release revokes the previous grant', async () => {
  const { bodies } = setup()
  const link = bodies.connect('River', river)
  const first = link.grant('one')!
  const second = link.grant('two')!
  expect([first.active(), second.active()]).toEqual([false, true])
  await link.release()
  await link.release()
  expect(second.active()).toBe(false)
})
test('invalid requests save nothing and an unreadable policy closes access until replaced', () => {
  const { bodies, home } = setup()
  for (const [mode, hours] of [['admin'], ['borrowed'], ['private', 1]] as const)
    expect(() => bodies.transfer('River', mode, hours)).toThrow('INVALID_LOCAL_POLICY')
  expect(bodies.inspect('River').policy).toEqual({ relationship: 'shared' })
  bodies.transfer(undefined, 'private')
  writeFileSync(home + '/.friday/local-body.json', 'broken')
  expect(bodies.inspect()).toMatchObject({ policy: null, active: false })
  bodies.transfer(undefined, 'shared')
  expect(bodies.inspect().active).toBe(true)
})
test('no transfer overrides a host opt-out, and trust applies to one connection', async () => {
  const closed = setup({ enabled: false }).bodies
  closed.transfer('River', 'private')
  const none = closed.connect('River', river)
  expect(none.grant('one')).toBeUndefined()
  expect(none.capabilities()).toEqual([])
  expect(closed.inspect('River')).toMatchObject({ available: false, active: false })
  const quiet = setup({ exec: false }).bodies
  quiet.transfer('River', 'private')
  expect(quiet.connect('River', river).grant('one')!.capabilities).not.toContain('sandbox.exec')
  const { bodies } = setup()
  expect((await turn(bodies.connect('River', river, true).grant('one')!, edit)).status).toBe(
    'completed',
  )
  expect(bodies.connect('River', river).grant('one')).toMatchObject({ approval: 'sensitive' })
})

const target = { name: 'build', type: 'ssh', target: 'dev@one' }
const pinned = 'sha256:' + 'a'.repeat(64)
function register(home: string, ...entries: object[]) {
  mkdirSync(home + '/.friday', { recursive: true })
  writeFileSync(
    home + '/.friday/bodies.json',
    JSON.stringify({ version: 1, selected: 'local', entries }),
  )
}
function cluster(options: Partial<BodyTransferOptions> = {}) {
  const remote = new MockBody()
  const close = vi.fn(async () => {})
  const open = vi.fn(async () => ({ body: remote, close }))
  const context = setup({ open, env: { FRIDAY_BODY_EXEC: '1' }, ...options })
  register(context.home, target)
  const link = context.bodies.connect('River', river)
  return { ...context, remote, close, connect: open, link }
}
const on = (body: string, { name, args }: Action): Action => ({ name, args: { body, ...args } })

test('the owner sees every Body and only this computer starts out lent', () => {
  const { bodies, home, root } = cluster({ env: { FRIDAY_BODY_URL: 'https://body.example/' } })
  const closed = { available: true, terminal: false, policy: { relationship: 'none' } }
  expect(bodies.list('River')).toEqual([
    {
      ...{ name: 'local', type: 'local', available: true, terminal: true, active: true, root },
      policy: { relationship: 'shared' },
    },
    { ...closed, name: 'docker', type: 'docker', active: false },
    { ...closed, name: 'remote', type: 'remote', target: 'https://body.example', active: false },
    { ...closed, ...target, active: false },
  ])
  bodies.transfer('River', 'shared', undefined, 'build')
  installed.ssh = false
  expect(bodies.inspect('River', 'build')).toMatchObject({ available: false, active: false })
  expect(bodies.connect('River', river).grant('one')).not.toHaveProperty('grants')
  installed.ssh = true
  expect(bodies.inspect('River', 'build').active).toBe(true)
  expect(bodies.inspect('Alex', 'build').active).toBe(false)
  register(home, { ...target, target: 'dev@two' })
  expect(bodies.inspect('River', 'build').policy).toEqual({ relationship: 'none' })
  expect(() => bodies.transfer('River', 'shared', undefined, 'gone')).toThrow('BODY_NOT_FOUND')
  register(home, { ...target, type: 'local' })
  expect(() => bodies.list('River')).toThrow('INVALID_REGISTRY')
})
test('one turn uses several Bodies and each follows its own relationship', async () => {
  const { bodies, link, remote, connect, root, close } = cluster()
  const alone = link.grant('one')!
  expect(alone).not.toHaveProperty('grants')
  bodies.transfer('River', 'private', undefined, 'build')
  const both = link.grant('one')!
  expect(link.grant('one')).toBe(both)
  expect(alone.active()).toBe(true)
  expect(Object.keys((both as BodyGrantSet).grants)).toEqual(['local', 'build'])
  expect(connect).not.toHaveBeenCalled()

  const state = await turn(both, on('build', edit), on('local', edit))
  expect(state.approval).toEqual(on('local', edit))
  expect(remote.calls).toEqual([edit])
  expect(connect).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ target, scope: { ...river, session: 'one' }, exec: true }),
  )
  expect(() => readFileSync(root + '/package.json')).toThrow()
  expect(state.manifest.versions).toMatchObject({
    relationship: 'local:shared build:private',
    approval: 'local:sensitive build:automatic',
  })
  for (const tool of state.manifest.tools) {
    expect(tool.fields[0]).toBe('body')
    expect(tool.description).toContain('build: A temporary container on another host.')
    expect(tool.description).not.toContain('dev@one')
  }

  bodies.transfer('River', 'none')
  const single = link.grant('one')!
  expect(alone.active()).toBe(false)
  expect(Object.keys((single as BodyGrantSet).grants)).toEqual(['build'])
  expect(close).not.toHaveBeenCalled()
  bodies.transfer('River', 'none', undefined, 'build')
  expect(link.grant('one')).toBeUndefined()
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(link.capabilities()).toEqual([])
})
test('an unusable choice returns an error without running or ending the turn', async () => {
  const { bodies, link, remote, root, clock } = cluster({ env: {} })
  bodies.transfer('River', 'private')
  bodies.transfer('River', 'borrowed', 1, 'build')
  const both = link.grant('one')!
  const command: Action = { name: 'sandbox.exec', args: { command: 'pwd' } }
  clock.time += 3600000
  const state = await turn(
    both,
    on('gone', edit),
    on('build', command),
    on('build', look),
    on('local', edit),
  )
  expect(state.status).toBe('completed')
  expect(
    state.history.map((item) => [item.failed, item.result.match(/INVALID|UNAVAIL/)?.[0]]),
  ).toEqual([
    [true, 'INVALID'],
    [true, 'UNAVAIL'],
    [true, 'UNAVAIL'],
    [undefined, undefined],
  ])
  expect(remote.calls).toEqual([])
  expect(readFileSync(root + '/package.json', 'utf8')).toBe('{}')
})
test('an unreachable Body fails its own call, and a broken connection is replaced', async () => {
  const { bodies, link, remote, connect, close } = cluster()
  bodies.transfer('River', 'private', undefined, 'build')
  const grant = link.grant('one')!
  connect.mockRejectedValueOnce(Error('offline'))
  const first = await turn(grant, on('build', look), on('build', look))
  expect(first.status).toBe('completed')
  expect(first.history.map((item) => item.failed)).toEqual([true, undefined])
  expect(connect).toHaveBeenCalledTimes(2)
  const execute = vi.spyOn(remote, 'execute')
  execute.mockImplementationOnce(async function* ({ executionId }) {
    yield { type: 'failed', executionId, retryable: false }
  })
  close.mockRejectedValueOnce(Error('already gone'))
  await turn(grant, on('build', look), on('build', look))
  expect(close).toHaveBeenCalledOnce()
  expect(connect).toHaveBeenCalledTimes(3)
  await link.release()
  expect(close).toHaveBeenCalledTimes(2)
})
test('stopping while a Body connects sends nothing to it, and a lost write stays unverified', async () => {
  const { bodies, link, remote, connect, close } = cluster()
  bodies.transfer('River', 'private', undefined, 'build')
  const grant = link.grant('one')!
  const start = (run: string) =>
    createFriday({
      scope: { ...river, session: 'one', run },
      bodyAccess: grant,
      limits: { steps: 3 },
      provider: {
        async *generate() {
          const action = on('build', edit)
          yield { type: 'completed' as const, usage: 1, reply: { kind: 'tool' as const, action } }
        },
      },
    })
  let finish!: (value: Awaited<ReturnType<typeof connect>>) => void
  connect.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  const early = start('early')
  const stopped = early.run('go')
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce())
  early.cancel()
  await stopped
  finish({ body: remote, close })
  await new Promise((resolve) => setTimeout(resolve))
  expect(remote.calls).toEqual([])

  vi.spyOn(remote, 'execute').mockImplementationOnce(async function* ({ executionId }) {
    yield { type: 'failed', executionId, retryable: false }
  })
  const lost = start('lost')
  expect(JSON.parse((await lost.run('go')).history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
  const idle = link.release()
  await idle
  expect(grant.active()).toBe(false)
})
test('a combined grant forwards cancellation and receipts, and revokes as one', async () => {
  const { bodies, link, remote } = cluster()
  bodies.transfer('River', 'private', undefined, 'build')
  const grant = link.grant('one') as BodyGrantSet
  const lost = vi.spyOn(remote, 'execute').mockImplementationOnce(async function* (request) {
    yield { type: 'progress', executionId: request.executionId, message: 'working' }
  })
  const inspect = vi.spyOn(remote, 'inspect')
  const cancel = vi.spyOn(remote, 'cancel')
  const replies: Action[] = [on('build', edit)]
  const run = createFriday({
    scope: { ...river, session: 'one', run: 'lost' },
    bodyAccess: grant,
    provider: {
      async *generate() {
        const action = replies.shift()
        yield {
          type: 'completed' as const,
          usage: 1,
          reply: action
            ? { kind: 'tool' as const, action }
            : { kind: 'text' as const, text: 'ok' },
        }
      },
    },
  })
  inspect.mockImplementationOnce(async (executionId) => ({ status: 'unknown', executionId }))
  expect(JSON.parse((await run.run('go')).history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
  expect(lost).toHaveBeenCalledOnce()
  expect(inspect).toHaveBeenCalledOnce()

  lost.mockImplementationOnce(async function* (_, signal) {
    await new Promise((resolve) => signal.addEventListener('abort', resolve))
    signal.throwIfAborted()
  })
  replies.push(on('build', look))
  const stopped = createFriday({
    scope: { ...river, session: 'one', run: 'stopped' },
    bodyAccess: grant,
    provider: {
      async *generate() {
        const action = replies.shift()
        yield {
          type: 'completed' as const,
          usage: 1,
          reply: action
            ? { kind: 'tool' as const, action }
            : { kind: 'text' as const, text: 'ok' },
        }
      },
    },
  })
  const result = stopped.run('go')
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(2), { timeout: 1000 })
  stopped.cancel()
  expect((await result).status).toBe('cancelled')
  expect(cancel).toHaveBeenCalledOnce()

  // The connection is dropped with the stopped write, so nobody can vouch for it.
  await new Promise((resolve) => setTimeout(resolve))
  lost.mockImplementationOnce(async function* ({ executionId }) {
    half.cancel()
    yield { type: 'failed', executionId, retryable: false }
  })
  replies.push(on('build', edit))
  const half = createFriday({
    scope: { ...river, session: 'one', run: 'half' },
    bodyAccess: grant,
    provider: {
      async *generate() {
        const action = replies.shift()
        yield {
          type: 'completed' as const,
          usage: 1,
          reply: action
            ? { kind: 'tool' as const, action }
            : { kind: 'text' as const, text: 'ok' },
        }
      },
    },
  })
  expect((await half.run('go')).status).toBe('needs_reconciliation')
  await new Promise((resolve) => setTimeout(resolve))
  await expect(half.reconcileBody()).rejects.toThrow('UNVERIFIED_BODY_RESULT')
  grant.revoke()
  expect(grant.active()).toBe(false)
})
test('a Body that is not lent can never yield a grant', () => {
  const issue = () =>
    issueTransfer(
      new MockBody(),
      { relationship: 'none' },
      { ...river, session: 'one' },
      { exec: true },
    )
  expect(issue).toThrow('INVALID_BODY_GRANT')
})
test('only separately issued grants for the same agent can be combined', () => {
  const { bodies } = setup()
  const other = bodies.connect('Alex', { ...river, principal: 'alex' }).grant('one')!
  const grant = bodies.connect('River', river).grant('one') as BodyGrant
  const item = { name: 'local', description: 'here', grant }
  for (const members of [
    [],
    [item, item],
    [{ ...item, name: 'no space' }],
    [{ ...item, description: 1 as never }],
    [{ ...item, grant: { ...grant } }],
    [item, { ...item, name: 'other', grant: other as BodyGrant }],
  ])
    expect(() => combineBodyGrants(members)).toThrow('INVALID_BODY_GRANT')
})
test('a saved Docker target, SSH and the remote worker use their own connector', async () => {
  const token = 'a'.repeat(36)
  const scope = { tenant: 't', workspace: 'w', principal: 'p', session: 's' }
  const id = 'docker@1:' + crypto.randomUUID()
  const wire = vi.fn(async (_: string, init: RequestInit) => {
    const rpc = JSON.parse(String(init.body))
    expect(rpc.scope).toEqual(scope)
    return Response.json(
      rpc.method === 'connect'
        ? { id, tools: ['fs.read'] }
        : { executionId: rpc.data.executionId, status: 'completed', result: 'remote text' },
    )
  })
  vi.stubGlobal('fetch', wire)
  spawned.mockImplementation(() => {
    throw Error('blocked')
  })
  const { bodies, home } = setup({
    env: {
      FRIDAY_BODY_URL: 'https://body.example',
      FRIDAY_BODY_TOKEN: token,
      FRIDAY_BODY_SCOPE: JSON.stringify(scope),
    },
  })
  register(home, target, { name: 'pinned', type: 'docker', image: pinned })
  for (const name of ['remote', 'build', 'pinned'])
    bodies.transfer('River', 'shared', undefined, name)
  const link = bodies.connect('River', river)
  const state = await turn(
    link.grant('one')!,
    on('remote', look),
    on('build', look),
    on('pinned', look),
  )
  expect(state.history.map((item) => item.failed ?? item.result)).toEqual([
    'remote text',
    true,
    true,
  ])
  expect(spawned.mock.calls.map(([command]) => command)).toEqual(['ssh', 'docker'])
  await link.release()
})
