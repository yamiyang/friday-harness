import { expect, test, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import {
  bodyTransfers,
  combineBodyGrants,
  createBodyAuthority,
  createFridaySession,
  ownerReview,
  parseConsent,
  selectBody,
  type Action,
  type Body,
  type BodyApproval,
  type BodyGrant,
  type BodyGrantSet,
  type ConsentRequest,
  type ModelProvider,
} from '@friday/agent'

const owner = { tenant: 'local', workspace: 'studio', principal: 'carol', session: 'desk' }
const subject = { principal: 'alice', session: 'chat' }
const scope = { tenant: 'local', workspace: 'studio', ...subject, run: 'r' }
const write: Action = { name: 'fs.write', args: { path: 'notes.txt', content: 'hi' } }
const risky: Action = { name: 'fs.write', args: { path: 'package.json', content: '{}' } }
const names = ['fs.read', 'fs.write'] as const

// A readable stand-in for a real key. Only carol's signature is valid.
const sign = (challenge: string, by = 'carol') => by + ':' + challenge
const verify = (challenge: string, signature: string) => signature === sign(challenge)

function fixture(approval?: BodyApproval, lifetimeMs?: number, id = 'body-1') {
  const calls: Action[] = []
  const body: Body = {
    id,
    revision: 0,
    capabilities: async () => [...names],
    async *execute({ action, executionId }) {
      calls.push(action)
      yield { type: 'completed', executionId, result: 'done' }
    },
    cancel: async () => {},
    inspect: async (executionId) => ({ status: 'unknown', executionId }),
  }
  const clock = { now: 1000 }
  const authority = createBodyAuthority(body, owner, () => clock.now, { verify, lifetimeMs })
  const issue = (expiresAt = 1e9) =>
    authority.issue({
      ...subject,
      relationship: 'borrowed',
      capabilities: names,
      expiresAt,
      approval,
    })
  return { calls, clock, authority, issue, grant: issue() }
}
function session(bodyAccess: BodyGrant | BodyGrantSet, ...actions: Action[]) {
  const provider: ModelProvider = {
    async *generate() {
      const action = actions.shift()
      yield {
        type: 'completed',
        usage: 1,
        reply: action ? { kind: 'tool', action } : { kind: 'text', text: 'ok' },
      }
    },
  }
  return createFridaySession({ provider, scope, bodyAccess })
}

test('the borrower alone cannot approve an action on a body it does not own', async () => {
  const { grant, calls } = fixture()
  const state = await session(grant, write).send('go', async () => true)
  expect(calls).toEqual([])
  // Nothing was dispatched, so the turn continues without reconciliation.
  expect(state).toMatchObject({ status: 'completed', output: 'ok', history: [{ failed: true }] })
  expect(state.history).toHaveLength(1)
  expect(state.history[0]!.result).toContain('UNAVAILABLE')
})

test('the signature of the body owner allows the shown action exactly once', async () => {
  const { grant, calls } = fixture()
  const seen: ConsentRequest[] = []
  const review = ownerReview(grant, async (request) => {
    seen.push(request)
    return sign(request.challenge)
  })
  const state = await session(grant, write, write).send('go', review)
  expect(state.output).toBe('ok')
  expect(calls).toEqual([write, write])
  expect(seen).toHaveLength(2)
  expect(seen[0]!.challenge).not.toBe(seen[1]!.challenge)
  expect(parseConsent(seen[0]!.challenge)).toEqual({
    id: seen[0]!.id,
    bodyId: 'body-1',
    grantId: grant.id,
    tenant: 'local',
    workspace: 'studio',
    ...subject,
    action: write,
    expiresAt: 601000,
  })
  expect(seen[0]!.expiresAt).toBe(601000)
})

test('an owner who declines, stays silent or fails to answer allows nothing', async () => {
  for (const answer of [undefined, '', 'carol:other']) {
    const { grant, calls } = fixture()
    const state = await session(grant, write).send(
      'go',
      ownerReview(grant, async () => answer),
    )
    expect(state.output).toBe('denied')
    expect(calls).toEqual([])
  }
})

test('a signature is bound to its signer, request and grant', async () => {
  const { grant, issue } = fixture()
  const other = issue()
  const first = grant.request(write)
  const second = grant.request(write)
  expect(await grant.accept(first.id, sign(first.challenge, 'alice'))).toBe(false)
  expect(await grant.accept(first.id, sign(second.challenge))).toBe(false)
  expect(await other.accept(first.id, sign(first.challenge))).toBe(false)
  expect(await grant.accept('missing', sign(first.challenge))).toBe(false)
  expect(await grant.accept(first.id, sign(first.challenge))).toBe(true)
  expect(await grant.accept(first.id, sign(first.challenge))).toBe(false)
})

test('two copies of one signature cannot both be accepted', async () => {
  const { grant } = fixture()
  const { id, challenge } = grant.request(write)
  const both = [grant.accept(id, sign(challenge)), grant.accept(id, sign(challenge))]
  expect((await Promise.all(both)).filter(Boolean)).toHaveLength(1)
})

test('an unsigned request and a used signature both allow nothing', async () => {
  const unsigned = fixture()
  await session(unsigned.grant, write).send('go', async () => {
    unsigned.grant.request(write)
    return true
  })
  expect(unsigned.calls).toEqual([])

  const used = fixture()
  const review = ownerReview(used.grant, async ({ challenge }) => sign(challenge))
  let turn = 0
  await session(used.grant, write, write).send('go', async (action) =>
    turn++ ? true : review(action),
  )
  expect(turn).toBe(2)
  expect(used.calls).toEqual([write])
})

test('consent for one action never covers different arguments', async () => {
  const { grant, calls } = fixture()
  const state = await session(grant, risky).send('go', async () => {
    const { id, challenge } = grant.request(write)
    return grant.accept(id, sign(challenge))
  })
  expect(state.history[0]!.failed).toBe(true)
  expect(calls).toEqual([])
})

test('later changes to the action object do not change what the owner signed', () => {
  const { grant } = fixture()
  const action = structuredClone(write)
  const { challenge } = grant.request(action)
  action.args.path = 'other.txt'
  expect(parseConsent(challenge).action).toEqual(write)
})

test('expired or revoked consent is refused before and after the signature', async () => {
  const late = fixture(undefined, 50)
  const pending = late.grant.request(write)
  late.clock.now += 50
  expect(await late.grant.accept(pending.id, sign(pending.challenge))).toBe(false)

  const slow = fixture(undefined, 50)
  const review = ownerReview(slow.grant, async ({ challenge }) => sign(challenge))
  const state = await session(slow.grant, write).send('go', async (action) => {
    const accepted = await review(action)
    slow.clock.now += 50
    return accepted
  })
  expect(state.history[0]!.failed).toBe(true)
  expect(slow.calls).toEqual([])

  const gone = fixture()
  const request = gone.grant.request(write)
  gone.grant.revoke()
  expect(await gone.grant.accept(request.id, sign(request.challenge))).toBe(false)
  expect(() => gone.grant.request(write)).toThrow('BODY_ACCESS_DENIED')
})

test('a new request does not revive an expired one', async () => {
  const { grant, clock } = fixture(undefined, 50)
  const old = grant.request(write)
  clock.now += 50
  const fresh = grant.request(write)
  expect(await grant.accept(old.id, sign(old.challenge))).toBe(false)
  expect(await grant.accept(fresh.id, sign(fresh.challenge))).toBe(true)
})

test('consent cannot outlive the grant or exceed its capabilities', () => {
  const { issue } = fixture()
  const grant = issue(5000)
  expect(grant.request(write).expiresAt).toBe(5000)
  expect(() => grant.request({ name: 'sandbox.exec', args: { command: 'id' } })).toThrow(
    'BODY_ACCESS_DENIED',
  )
})

test('the owner decides which actions need a signature', async () => {
  const automatic = fixture('automatic')
  expect((await session(automatic.grant, risky).send('go')).output).toBe('ok')
  expect(automatic.calls).toEqual([risky])
  const sensitive = fixture('sensitive')
  const ask = vi.fn(async ({ challenge }: ConsentRequest) => sign(challenge))
  const state = await session(sensitive.grant, write, risky).send(
    'go',
    ownerReview(sensitive.grant, ask),
  )
  expect(state.output).toBe('ok')
  expect(sensitive.calls).toEqual([write, risky])
  expect(ask).toHaveBeenCalledOnce()
})

test('a body without an owner key keeps the review of its host', () => {
  const { grant } = fixture()
  const body = { id: 'b' } as Body
  const plain = createBodyAuthority(body, owner).issue({
    ...subject,
    relationship: 'shared',
    capabilities: names,
  })
  expect(() => plain.request(write)).toThrow('NO_OWNER_KEY')
  expect(grant.request(write).id).toMatch(/^[0-9a-f-]{36}$/)
})

test('only a complete consent text can be shown to an owner', () => {
  const { grant } = fixture()
  const { challenge } = grant.request(write)
  const fields = JSON.parse(challenge)
  for (const text of [
    '{',
    'null',
    '[]',
    JSON.stringify({ ...fields, type: 'login' }),
    JSON.stringify({ ...fields, extra: 'hidden' }),
    JSON.stringify({ ...fields, principal: undefined }),
    JSON.stringify({ ...fields, expiresAt: '1' }),
    JSON.stringify({ ...fields, session: 1 }),
    JSON.stringify({ ...fields, action: null }),
    JSON.stringify({ ...fields, action: { name: 1, args: {} } }),
    JSON.stringify({ ...fields, action: { ...write, note: 'hidden' } }),
    JSON.stringify({ ...fields, action: { name: 'x', args: { path: 1 } } }),
    JSON.stringify({ ...fields, action: { name: 'x', args: null } }),
    ' ' + challenge,
  ])
    expect(() => parseConsent(text), text).toThrow('INVALID_CONSENT')
})

test('a shared body without an end date still asks its owner', async () => {
  const { authority } = fixture()
  const grant = authority.issue({
    ...subject,
    relationship: 'shared',
    capabilities: names,
    approval: 'always',
  })
  const { id, challenge, expiresAt } = grant.request(write)
  expect(expiresAt).toBe(601000)
  expect(await grant.accept(id, sign(challenge))).toBe(true)
})

test('invalid lifetimes are refused', () => {
  for (const lifetime of [0, 1.5, Number.NaN])
    expect(() => fixture(undefined, lifetime)).toThrow('INVALID_CONSENT_LIFETIME')
})

const on = (body: string, { name, args }: Action): Action => ({ name, args: { body, ...args } })
function pair() {
  const desk = fixture('always', undefined, 'desk')
  const lab = fixture('always', undefined, 'lab')
  const set = combineBodyGrants([
    { name: 'desk', description: 'here', grant: desk.grant },
    { name: 'lab', description: 'there', grant: lab.grant },
  ])
  return { desk, lab, set }
}

test('each Body in a set asks its own owner about the exact action it receives', async () => {
  const { desk, lab, set } = pair()
  const asked: [string, Action][] = []
  const review = ownerReview(set, async ({ challenge }, grant) => {
    asked.push([grant.bodyId, parseConsent(challenge).action])
    return grant === lab.grant ? sign(challenge) : undefined
  })
  const allowed = await session(set, on('lab', write)).send('go', review)
  expect(allowed.output).toBe('ok')
  const refused = await session(set, on('desk', write)).send('go', review)
  expect(refused.output).toBe('denied')
  expect(asked).toEqual([
    ['lab', write],
    ['desk', write],
  ])
  expect([desk.calls, lab.calls]).toEqual([[], [write]])
})

test('consent for one Body never covers another Body in the set', async () => {
  const { desk, lab, set } = pair()
  const state = await session(set, on('desk', write)).send('go', async () => {
    const { id, challenge } = lab.grant.request(write)
    return lab.grant.accept(id, sign(challenge))
  })
  expect(state.history[0]!.failed).toBe(true)
  expect([desk.calls, lab.calls]).toEqual([[], []])
})

test('the Body of an action is selected from issued grants only', async () => {
  const { lab, set } = pair()
  expect(selectBody(set, on('lab', write))).toEqual({ grant: lab.grant, action: write })
  expect(selectBody(lab.grant, write)).toEqual({ grant: lab.grant, action: write })
  const ask = vi.fn(async () => 'x')
  for (const action of [write, on('attic', write), on('lab', { name: 'sandbox.exec', args: {} })]) {
    expect(selectBody(set, action)).toBeUndefined()
    expect(await ownerReview(set, ask)(action)).toBe(false)
  }
  expect(selectBody({ ...lab.grant }, write)).toBeUndefined()
  const other: Action = { name: 'contact.send', args: { to: 'bob' } }
  expect(selectBody(lab.grant, other)).toBeUndefined()
  expect(selectBody(set, other)).toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
})

test('a transferred Body asks its absent owner about everything unless the agent owns it', async () => {
  const home = mkdtempSync('.consent-')
  try {
    const root = home + '/project'
    mkdirSync(root)
    writeFileSync(root + '/readme.txt', 'private')
    const read: Action = { name: 'fs.read', args: { path: 'readme.txt' } }
    const bodies = bodyTransfers({ home, root, consent: { verify } })
    const link = bodies.connect('River', { tenant: 't', workspace: 'w', principal: 'river' })
    async function run(action: Action, review?: 'owner' | 'borrower') {
      const actions = [action]
      const grant = link.grant('chat') as BodyGrant
      const session = createFridaySession({
        provider: {
          async *generate() {
            const next = actions.shift()
            yield {
              type: 'completed',
              usage: 1,
              reply: next ? { kind: 'tool', action: next } : { kind: 'text', text: 'ok' },
            }
          },
        },
        scope: { tenant: 't', workspace: 'w', principal: 'river', session: 'chat', run: 'r' },
        bodyAccess: grant,
      })
      const { history } = await session.send(
        'go',
        review === 'owner'
          ? ownerReview(grant, async ({ challenge }) => sign(challenge))
          : review && (async () => true),
      )
      return history[0]?.failed ? undefined : history[0]?.result
    }
    // Shared is the default. A plain read would be automatic with the owner present.
    expect(await run(read)).toBeUndefined()
    expect(await run(read, 'borrower')).toBeUndefined()
    expect(await run(read, 'owner')).toBe('private')
    bodies.transfer('River', 'borrowed', 1)
    expect(await run(write, 'borrower')).toBeUndefined()
    expect(existsSync(root + '/notes.txt')).toBe(false)
    expect(await run(write, 'owner')).toBeDefined()
    expect(existsSync(root + '/notes.txt')).toBe(true)
    bodies.transfer('River', 'private')
    expect(await run(read)).toBe('private')
    await link.release()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
