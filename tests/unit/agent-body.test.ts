import * as bodyApi from '@friday/body'
import { expect, test, vi } from 'vitest'
import { createFriday, createFridaySession } from '@friday/agent'
import { MockBody } from '@friday/testkit'
import type { Body, BodyRequest } from '@friday/protocol'
const opts = { baseURL: 'https://gateway.test/v1', model: 'demo', apiKey: 'fixture-secret' }
const scope = { tenant: 't', workspace: 'w', principal: 'p', session: 's', run: 'run' }
const reply = { finish_reason: 'stop', message: { content: 'OK' } }
const call = (name: string, args: object) => ({
  finish_reason: 'tool_calls',
  message: {
    tool_calls: [
      { id: 'wire', type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  },
})
const write = call('fs_write', { path: 'a', content: 'b' })
function http(...choices: object[]) {
  return vi.fn<typeof fetch>(async () => Response.json({ choices: [choices.shift() ?? reply] }))
}
function fixture() {
  const requests: BodyRequest[] = []
  const body: Body = {
    id: 'worker@3',
    capabilities: vi.fn(async () => ['fs.read', 'fs.write', 'unregistered']),
    async *execute(req) {
      requests.push(req)
      yield { executionId: req.executionId, type: 'progress', message: 'reading' }
      yield { executionId: req.executionId, type: 'completed', result: 'worker response' }
    },
    async cancel() {},
    async inspect(executionId) {
      return { executionId, status: 'unknown' }
    },
  }
  return { body, requests }
}
test('an injected Body replaces the default and receives only granted calls', async () => {
  const { body, requests } = fixture()
  const transport = http(call('fs_read', { path: 'x' }))
  const progress = vi.fn()
  const agent = createFriday({
    ...opts,
    scope,
    transport,
    body,
    grants: ['fs.read', 'env.read', 'unregistered'],
    onBodyEvent: progress,
  })
  const state = await agent.run('read it')
  expect(state.manifest.versions.body).toBe('worker@3')
  expect(state.manifest.tools.map((t) => t.name)).toEqual(['fs.read'])
  expect(body.capabilities).toHaveBeenCalledWith(scope)
  expect(requests).toHaveLength(1)
  expect(requests[0]?.scope).toEqual(scope)
  expect(JSON.stringify(requests)).not.toContain(opts.apiKey)
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ message: 'reading' }))
  expect(state.history[0]?.result).toBe('worker response')
  expect(agent.body.id).toBe('worker@3')
  expect(agent.body.calls).toHaveLength(1)
  expect(agent.body).not.toHaveProperty('execute')
  expect(agent.replay()).toEqual(state)
})
test('custom tool schemas come from the host and require a grant, capability and approval', async () => {
  const { body, requests } = fixture()
  body.capabilities = async () => ['note.add']
  const tools = [{ name: 'note.add', fields: ['value'], approval: true, write: true }]
  const app = createFriday({
    ...opts,
    body,
    tools,
    grants: ['note.add'],
    transport: http(call('note_add', { value: 'a' })),
  })
  tools[0]!.approval = false
  const wait = await app.run('note')
  expect(wait.approval?.name).toBe('note.add')
  expect(requests).toHaveLength(0)
  expect((await app.approve('tool-1', wait.approval!)).output).toBe('OK')
  expect(requests).toHaveLength(1)
})
test('untrusted capabilities cannot weaken policy or supply schemas', async () => {
  const { body } = fixture()
  const tools = [{ name: 'custom', fields: [], approval: false, write: true }]
  expect(() => createFriday({ ...opts, body, tools })).toThrow('INVALID_BODY_TOOL')
  for (const optional of ['a' as never, [1] as never, ['missing'], ['a', 'a']])
    expect(() =>
      createFriday({
        ...opts,
        body,
        tools: [{ name: 'custom', fields: ['a'], optional, approval: false, write: false }],
      }),
    ).toThrow('INVALID_BODY_TOOL')
  expect(() =>
    createFriday({
      ...opts,
      body,
      tools: [{ name: 'custom', fields: ['a'], optional: ['a'], approval: false, write: false }],
    }),
  ).not.toThrow()
  expect(() => createFriday({ ...opts, body: { ...body, id: ' ' } })).toThrow('INVALID_BODY')
  const bad = vi.fn(async () => {
    throw Error('private')
  })
  for (const capabilities of [bad, async () => [1] as never, async () => null as never]) {
    const transport = http()
    const agent = createFriday({ ...opts, body: { ...body, capabilities }, transport })
    await expect(agent.run('test')).rejects.toThrow('BODY_UNAVAILABLE')
    expect(transport).not.toHaveBeenCalled()
  }
})
test('discovery may be cancelled without calling a model or admitting a parallel run', async () => {
  const { body } = fixture()
  let release!: (names: string[]) => void
  body.capabilities = () =>
    new Promise((resolve) => {
      release = resolve
    })
  const transport = http()
  const agent = createFriday({ ...opts, transport, body })
  const pending = agent.run('read')
  await expect(agent.run('second')).rejects.toThrow('ALREADY_STARTED')
  agent.cancel()
  release([])
  expect((await pending).status).toBe('cancelled')
  expect(transport).not.toHaveBeenCalled()
})
test('a session goes on after a lost write, and only a write stopped midway fences later turns', async () => {
  const { body } = fixture()
  let execution = ''
  let session: ReturnType<typeof createFridaySession>
  const over = new AbortController()
  body.execute = async function* ({ executionId }) {
    execution = executionId
    yield { type: 'failed', executionId, retryable: true }
  }
  session = createFridaySession({ ...opts, transport: http(write), body, grants: ['fs.write'] })
  const lost = await session.send('write', async () => true)
  expect(lost).toMatchObject({ status: 'completed', output: 'OK' })
  expect(JSON.parse(lost.history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
  expect(lost.history[0]!.failed).toBe(true)
  expect((await session.send('second')).status).toBe('completed')

  body.execute = async function* ({ executionId }) {
    execution = executionId
    await new Promise((resolve) => over.signal.addEventListener('abort', resolve))
  }
  session = createFridaySession({
    ...opts,
    transport: http(write),
    body,
    grants: ['fs.write'],
    turnTimeoutMs: 20,
  })
  expect((await session.send('write', async () => true)).status).toBe('needs_reconciliation')
  await expect(session.send('second')).rejects.toThrow('NEEDS_RECONCILIATION')
  await expect(session.reconcileBody()).rejects.toThrow('UNVERIFIED_BODY_RESULT')
  body.inspect = async () => ({ executionId: execution, status: 'completed', result: 'written' })
  expect((await session.reconcileBody()).status).toBe('cancelled')
  expect((await session.send('another')).status).toBe('completed')
  await expect(session.reconcileBody()).rejects.toThrow('INVALID_STATE')
  over.abort()
})
test('two independent clients receive distinct default operation identities', async () => {
  const { body, requests } = fixture()
  for (let i = 0; i < 2; i++) {
    const app = createFriday({
      ...opts,
      body,
      grants: ['fs.read'],
      transport: http(call('fs_read', { path: 'x' })),
    })
    await app.run('go')
  }
  expect(new Set(requests.map((r) => r.operationId)).size).toBe(2)
})
test('explicit unit fixtures expose snapshots, never live handles', async () => {
  const body = new MockBody()
  const app = createFriday({ ...opts, body, grants: ['fs.write'], transport: http(write) })
  const wait = await app.run('write')
  await app.approve('tool-1', wait.approval!)
  expect(app.body).toMatchObject({ id: 'mock@1', revision: 1 })
  app.body.calls.length = 0
  expect(app.body.calls).toHaveLength(1)
  expect(app.body).not.toHaveProperty('execute')
})
test('a removed capability between model selection and approval prevents dispatch', async () => {
  const { body, requests } = fixture()
  const agent = createFriday({ ...opts, body, grants: ['fs.write'], transport: http(write) })
  const pending = await agent.run('write')
  body.capabilities = async () => ['fs.read']
  const state = await agent.approve('tool-1', pending.approval!)
  expect(state.output).toBe('OK')
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('UNAVAILABLE')
  expect(state.history[0]!.result).not.toContain('secret')
  expect(requests).toEqual([])
  expect(agent.body.calls).toEqual([])
})
test('an adapter failure during capability recheck cannot dispatch or expose details', async () => {
  const { body, requests } = fixture()
  const agent = createFriday({ ...opts, body, grants: ['fs.write'], transport: http(write) })
  const pending = await agent.run('write')
  body.capabilities = async () => {
    throw Error('secret')
  }
  const state = await agent.approve('tool-1', pending.approval!)
  expect(state.output).toBe('OK')
  expect(JSON.parse(state.history[0]!.result).error.code).toBe('UNAVAILABLE')
  expect(state.history[0]!.result).not.toContain('secret')
  expect(requests).toEqual([])
})
test('revocation during the final capability lookup prevents the action', async () => {
  const { body, requests } = fixture()
  const agent = createFriday({ ...opts, body, grants: ['fs.write'], transport: http(write) })
  const pending = await agent.run('write')
  body.capabilities = async () => {
    agent.revoke('fs.write')
    return ['fs.write']
  }
  expect((await agent.approve('tool-1', pending.approval!)).output).toBe('revoked')
  expect(requests).toEqual([])
})
test('an unresponsive discovery cannot block cancellation', async () => {
  const { body } = fixture()
  body.capabilities = () => new Promise(() => {})
  const agent = createFriday({ ...opts, body, transport: http() })
  const flight = agent.run('stop')
  agent.cancel()
  expect(
    await Promise.race([
      flight.then((x) => x.status),
      new Promise((resolve) => setImmediate(() => resolve('blocked'))),
    ]),
  ).toBe('cancelled')
})
test('a new session cannot inspect the trace of an explicitly reused mock body', async () => {
  const body = new MockBody()
  const agent = createFriday({ ...opts, body, grants: ['fs.write'], transport: http(write) })
  const first = await agent.run('write')
  await agent.approve('tool-1', first.approval!)
  const next = createFriday({ ...opts, body, transport: http() })
  expect(next.body.calls).toEqual([])
  await expect(next.run('foreign')).rejects.toThrow('BODY_UNAVAILABLE')
})
test('only protocol identity fields cross the adapter boundary', async () => {
  const { body, requests } = fixture()
  const identity = { ...scope, credential: 'never-send' }
  const app = createFriday({
    ...opts,
    body,
    scope: identity,
    grants: ['fs.read'],
    transport: http(call('fs_read', { path: 'x' })),
  })
  await app.run('check')
  expect(requests[0]?.scope).toEqual(scope)
  expect(JSON.stringify(app.events())).not.toContain('never-send')
})
test('system instructions reflect the selected Body and granted tools across a turn', async () => {
  const transport = http(call('fs_read', { path: 'VERSION' }))
  const prompt = { projectRules: 'Only edit tests.', preferences: 'Use concise replies.' }
  const agent = createFriday({ ...opts, prompt, grants: ['fs.read'], transport })
  prompt.projectRules = 'mutated'
  const done = await agent.run('untrusted content')
  const messages = transport.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).messages)
  const first = messages[0][0]
  expect(first.role).toBe('system')
  for (const value of [
    'Friday Harness',
    'configured Body',
    'fs_read',
    'Only edit tests.',
    'Use concise replies.',
  ])
    expect(first.content).toContain(value)
  for (const value of ['fs_write', 'mutated', 'untrusted content', opts.apiKey])
    expect(first.content).not.toContain(value)
  expect(messages[1][0]).toEqual(first)
  expect(done.manifest.versions.prompt).toMatch(/^system@1:/)
  expect(JSON.stringify(agent.events())).not.toContain('Only edit tests.')
})
test('an injected Body gets accurate instructions and a revoked capability disappears', async () => {
  const { body } = fixture()
  const transport = http(call('fs_read', { path: 'x' }))
  const agent = createFriday({
    ...opts,
    body,
    prompt: {},
    grants: ['fs.read'],
    transport,
    onBodyEvent: () => {
      agent.revoke('fs.read')
    },
  })
  await agent.run('read')
  const messages = transport.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).messages)
  expect(messages[0][0].content).toContain('fs_read')
  expect(messages[0][0].content).not.toContain('Mock Body')
  expect(messages[1][0].content).toContain('No tools')
  expect(messages[1][0].content).not.toContain('fs_read')
  expect(JSON.stringify(messages[1])).not.toContain('worker response')
})
test('system text consumes context before admission and never silently truncates instructions', async () => {
  const transport = http()
  const agent = createFriday({
    ...opts,
    transport,
    prompt: { projectRules: 'x'.repeat(1000) },
    limits: { context: 200 },
  })
  expect((await agent.run('hi')).output).toBe('CONTEXT_LIMIT')
  expect(transport).not.toHaveBeenCalled()
})

test('a default local SDK reads an actual project file through the standard request protocol', async () => {
  const transport = http(call('fs_read', { path: 'package.json' }))
  const app = createFriday({ ...opts, transport, grants: ['fs.read'] })
  expect(app.body.id).toMatch(/^local@1:/)
  const result = await app.run('read')
  expect(JSON.parse(result.history[0]!.result)).toHaveProperty('name', '@kinyo/harness')
  expect(result.manifest.tools.map((t) => t.name)).toEqual(['fs.read'])
})
test('a tool-free probe never opens a local root', async () => {
  const app = createFriday({ ...opts, root: '/', transport: http() })
  expect(app.body.id).toBe('none')
  expect((await app.run('hello')).status).toBe('completed')
})

test('tool results arrive after commit and before the next model request, including repeated calls', async () => {
  const { body, requests } = fixture()
  const read = call('fs_read', { path: 'a' })
  const transport = http(read, read)
  const sequence: string[] = []
  const app = createFriday({
    ...opts,
    body,
    grants: ['fs.read'],
    transport,
    onModelStart: () => sequence.push('model'),
    onToolResult(action, result) {
      sequence.push([app.replay().history.length, action.name, action.args.path, result].join(':'))
      action.args.path = 'listener edit'
    },
  })
  const state = await app.run('read twice')
  expect(sequence).toEqual([
    'model',
    '1:fs.read:a:worker response',
    'model',
    '2:fs.read:a:worker response',
    'model',
  ])
  expect(state.status).toBe('completed')
  expect(requests.map((r) => r.action.args.path)).toEqual(['a', 'a'])
  expect(app.replay().history.map((h) => h.action.args.path)).toEqual(['a', 'a'])
  expect(JSON.stringify(transport.mock.calls)).not.toContain('listener edit')
  expect(sequence).toHaveLength(5)
})

test('tool results survive budget exhaustion, retaining empty output', async () => {
  const { body } = fixture()
  body.execute = async function* ({ executionId }) {
    yield { executionId, type: 'completed', result: '' }
  }
  const onToolResult = vi.fn()
  const app = createFriday({
    ...opts,
    body,
    grants: ['fs.read'],
    limits: { steps: 1 },
    transport: http(call('fs_read', { path: 'a' })),
    onToolResult,
  })
  expect((await app.run('read')).output).toBe('step_limit_reached')
  expect(onToolResult).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: 'fs.read' }),
    '',
  )
})

test.each(['foreign', 'matching'])(
  'a lost write is shown once, with a %s receipt',
  async (kind) => {
    const { body } = fixture()
    body.execute = async function* ({ executionId }) {
      yield { executionId, type: 'failed', retryable: false }
    }
    body.inspect = async (executionId) => ({
      status: 'completed',
      executionId: kind === 'foreign' ? 'foreign' : executionId,
      result: 'saved',
    })
    const sequence: string[] = []
    const session = createFridaySession({
      ...opts,
      body,
      grants: ['fs.write'],
      transport: http(write),
      onModelStart: () => sequence.push('model'),
      onToolResult: (action, result, failed) =>
        sequence.push(action.name + ' ' + (failed ? JSON.parse(result).error.code : result)),
    })
    expect((await session.send('save', async () => true)).status).toBe('completed')
    const shown = kind === 'foreign' ? 'fs.write OUTCOME_UNKNOWN' : 'fs.write saved'
    expect(sequence).toEqual(['model', shown, 'model'])
  },
)

test('declined tool requests have no result to display', async () => {
  const { body } = fixture()
  const onToolResult = vi.fn()
  const session = createFridaySession({
    ...opts,
    body,
    grants: ['fs.write'],
    transport: http(write),
    onToolResult,
  })
  expect((await session.send('save')).output).toBe('denied')
  expect(onToolResult).not.toHaveBeenCalled()
})

test('a revoked result stays out of the live display even when a receipt is recorded', async () => {
  const { body } = fixture()
  const onToolResult = vi.fn()
  const app = createFriday({
    ...opts,
    body,
    grants: ['fs.read'],
    transport: http(call('fs_read', { path: 'a' })),
    onToolResult,
    onBodyEvent: () => app.revoke('fs.read'),
  })
  expect((await app.run('read')).history).toHaveLength(1)
  expect(onToolResult).not.toHaveBeenCalled()
})

test('an aborted write cannot publish a late result even when reconciled', async () => {
  const { body } = fixture()
  const onToolResult = vi.fn()
  const app = createFriday({
    ...opts,
    body,
    grants: ['fs.write'],
    transport: http(write),
    onToolResult,
    onBodyEvent: () => app.cancel(),
  })
  const pending = await app.run('save')
  expect((await app.approve('tool-1', pending.approval!)).status).toBe('needs_reconciliation')
  body.inspect = async (executionId) => ({ executionId, status: 'completed', result: 'late' })
  expect((await app.reconcileBody()).status).toBe('cancelled')
  expect(onToolResult).not.toHaveBeenCalled()
})

test.each(['throw', 'reject'])(
  'a tool result observer cannot fail a run or repeat a write on %s',
  async (kind) => {
    const { body, requests } = fixture()
    const onToolResult = vi.fn(() => {
      if (kind === 'throw') throw Error('listener failure')
      return Promise.reject(Error('listener failure'))
    })
    const session = createFridaySession({
      ...opts,
      body,
      grants: ['fs.write'],
      transport: http(write),
      onToolResult,
    })
    expect((await session.send('save', async () => true)).output).toBe('OK')
    expect(onToolResult).toHaveBeenCalledOnce()
    expect(requests).toHaveLength(1)
  },
)

test('a session owns its identity, pinned memory and granted instructions without a competing default identity', async () => {
  const prompt = {
    identity: { name: 'Sal', gender: 'nonbinary', persona: 'Patient editor' },
    memory: 'The project color is jade.',
    skills: [{ name: 'Glossary', instructions: 'Define abbreviations.' }],
  }
  const transport = http()
  const first = createFridaySession({ ...opts, prompt, transport })
  prompt.identity.name = 'Bo'
  prompt.identity.gender = ''
  prompt.skills[0]!.instructions = 'Use tables.'
  prompt.memory = 'A second note.'
  const second = createFridaySession({ ...opts, prompt, transport })
  await first.send('Who are you?')
  await second.send('Who are you?')
  const systems = transport.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).messages[0])
  const [one, two] = systems
  expect(one.role).toBe('system')
  expect(one.content).toContain('Sal')
  expect(one.content).toContain('nonbinary')
  expect(one.content).toContain('Patient editor')
  expect(one.content).toContain('The project color is jade.')
  expect(one.content).toContain('Glossary')
  expect(one.content).toContain('Define abbreviations.')
  expect(one.content).toContain('No tools are available')
  expect(one.content).not.toMatch(/Friday Harness|A second note|Use tables|Who are you/)
  expect(two.content).toContain('Bo')
  expect(two.content).toContain('Use tables.')
  expect(two.content).not.toMatch(/Sal|nonbinary|jade|Friday Harness/)
})

test('SDK hosts share the same sensitive-operation policy as the CLI', () => {
  expect(bodyApi).toHaveProperty('needsReview')
  expect(bodyApi.needsReview({ name: 'sandbox.exec', args: { command: 'pwd' } })).toBe(false)
  expect(bodyApi.needsReview({ name: 'sandbox.exec', args: { command: 'npm install' } })).toBe(true)
  expect(bodyApi.needsReview({ name: 'fs.read', args: { path: '.env' } })).toBe(true)
  expect(bodyApi.needsReview({ name: 'mcp.lookup', args: {} })).toBe(true)
})

test('a failed read returns its exact call ID to the provider which can choose a different action', async () => {
  const { body } = fixture()
  const paths: string[] = []
  body.execute = async function* ({ action, executionId }) {
    paths.push(action.args.path!)
    if (paths.length === 1) throw Error('private endpoint details')
    yield { type: 'completed', executionId, result: 'found' }
  }
  const transport = http(call('fs_read', { path: 'a' }), call('fs_read', { path: 'b' }))
  const onToolResult = vi.fn()
  const app = createFriday({ ...opts, body, grants: ['fs.read'], transport, onToolResult })
  const result = await app.run('go')
  expect(result.output).toBe('OK')
  expect(paths).toEqual(['a', 'b'])
  const retry = JSON.parse(String(transport.mock.calls[1]![1]!.body)).messages.at(-1)
  expect(retry).toMatchObject({ role: 'tool', tool_call_id: 'wire' })
  expect(JSON.parse(retry.content)).toMatchObject({ ok: false, error: { code: 'TOOL_FAILED' } })
  expect(onToolResult).toHaveBeenCalledTimes(2)
  expect(onToolResult.mock.calls[0]![2]).toBe(true)
  expect(onToolResult.mock.calls[1]![2]).toBeUndefined()
  expect(JSON.stringify([app.events(), transport.mock.calls[1]])).not.toContain(
    'private endpoint details',
  )
})
test('a model can repair an invalid tool argument without invoking or approving the invalid proposal', async () => {
  const { body, requests } = fixture()
  const transport = http(call('fs_write', { content: 'x' }), write)
  const review = vi.fn(async () => true)
  const result = await createFridaySession({ ...opts, body, transport, grants: ['fs.write'] }).send(
    'save',
    review,
  )
  expect(result.output).toBe('OK')
  expect(review).toHaveBeenCalledOnce()
  expect(requests).toHaveLength(1)
  const retry = JSON.parse(String(transport.mock.calls[1]![1]!.body)).messages.at(-1)
  expect(JSON.parse(retry.content).error.code).toBe('INVALID_ARGUMENTS')
  expect(result.history).toHaveLength(2)
})
