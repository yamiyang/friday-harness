import { afterEach, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createFriday, localBodyTransfers, type Action, type BodyGrant } from '@friday/agent'

const homes: string[] = []
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function setup(options: { exec?: boolean; enabled?: boolean } = {}) {
  const home = mkdtempSync('.transfer-')
  homes.push(home)
  const root = home + '/project'
  mkdirSync(root)
  const clock = { time: 1000 }
  const open = (extra = options) =>
    localBodyTransfers({ home, root, now: () => clock.time, ...extra })
  return { home, root, clock, open, bodies: open() }
}
const river = { tenant: 'local', workspace: 'cwd', principal: 'river' }
const edit: Action = { name: 'fs.write', args: { path: 'package.json', content: '{}' } }
const look: Action = { name: 'fs.read', args: { path: 'package.json' } }
function turn(grant: BodyGrant, action: Action) {
  const replies: Action[] = [action]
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
  expect(link.policy()).toBeUndefined()
  expect(link.capabilities()).toEqual([])
  expect(bodies.inspect('River')).toMatchObject({ active: false, available: true })
})
test('a new session or a release revokes the previous grant', () => {
  const { bodies } = setup()
  const link = bodies.connect('River', river)
  const first = link.grant('one')!
  const second = link.grant('two')!
  expect([first.active(), second.active()]).toEqual([false, true])
  link.release()
  link.release()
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
  expect(bodies.connect('River', river).grant('one')!.approval).toBe('sensitive')
})
