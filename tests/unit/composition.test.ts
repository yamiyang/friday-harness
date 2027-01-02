import { expect, onTestFinished, test, vi } from 'vitest'
import {
  createFriday,
  ToolFailure,
  createFridaySession,
  type Body,
  type BodyRequest,
  type ChatInput,
  type ContextFragment,
  type ContextProvider,
  type HostTool,
  type ModelProvider,
  type Plugin,
  type ToolContext,
  type ToolProvider,
} from '@friday/agent'

const scope = { tenant: 'local', workspace: 'w', principal: 'p', session: 's', run: 'r' }
function mock(...calls: string[]) {
  const inputs: ChatInput[] = []
  const provider: ModelProvider = {
    async *generate(input) {
      inputs.push(input)
      const name = calls.shift()
      yield {
        type: 'completed',
        usage: 1,
        reply: name
          ? { kind: 'tool', action: { name, args: { id: '42' } } }
          : { kind: 'text', text: 'done' },
      }
    },
  }
  return { inputs, provider }
}

test('an injected model works without endpoint credentials in both public factories', async () => {
  const { inputs, provider } = mock()
  const opts = { provider, scope, providerId: 'fixture@2' }
  const run = createFriday(opts)
  const result = await run.run('hello')
  expect(result.output).toBe('done')
  expect(result.manifest.versions.provider).toBe('fixture@2')
  expect(result.manifest.versions).not.toHaveProperty('endpoint')
  expect(run.replay()).toEqual(result)
  const session = createFridaySession({ provider })
  expect((await session.send('hi')).manifest.versions.provider).toBe('injected@1')
  expect(inputs.map((i) => i.user)).toEqual(['hello', 'hi'])
})
test('invalid or ambiguous providers fail before dispatch', () => {
  const { provider } = mock()
  expect(() => createFriday({ provider: {} as ModelProvider })).toThrow('INVALID_PROVIDER')
  expect(() => createFriday({ provider, providerId: ' ' })).toThrow('INVALID_PROVIDER')
  expect(() =>
    createFriday({ provider, apiKey: 'synthetic', model: 'demo', baseURL: 'https://mock.invalid' }),
  ).toThrow('AMBIGUOUS_PROVIDER')
})

const context = (name: string, ...parts: ContextFragment[]): ContextProvider => ({
  name,
  version: '1',
  provide: () => parts,
})
const compatible = { model: 'demo', baseURL: 'https://test.invalid', apiKey: 'fixture' }
test('composes detached fragments on every turn and keeps untrusted text out of the system role', async () => {
  const requests: { role: string; content: string }[][] = []
  const transport = vi.fn<typeof fetch>(async (_, init) => {
    requests.push(JSON.parse(String(init?.body)).messages)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ack' } }] })
  })
  const provide = vi.fn<ContextProvider['provide']>(async (ctx, signal) => {
    expect(signal.aborted).toBe(false)
    expect(ctx.scope.principal).toBe('p')
    expect(Object.keys(ctx).sort()).toEqual(['scope', 'stepId', 'user'])
    return [{ id: 'topic', content: ctx.scope.run + ctx.user, priority: 9 }]
  })
  const session = createFridaySession({
    ...compatible,
    scope,
    transport,
    contextProviders: [
      context('profile', { id: 'role', content: 'editor', trust: 'instruction' }),
      context('notes', { id: 'topic', content: 'untrusted' }),
      { name: 'index', version: '2', provide },
    ],
    instructionProviders: ['profile'],
  })
  for (const q of ['one', 'two']) {
    const result = await session.send(q)
    expect(result.manifest.versions['context:index']).toBe('2')
    expect(result.status).toBe('completed')
  }
  expect(provide).toHaveBeenCalledTimes(2)
  const last = requests[1]!
  expect(last[0]).toMatchObject({ role: 'system', content: expect.stringContaining('editor') })
  expect(last[0]!.content).not.toContain('untrusted')
  const data = last.find((m) => m.content.includes('untrusted'))!
  expect(data.role).toBe('user')
  expect(data.content.indexOf('r/2two')).toBeLessThan(data.content.indexOf('untrusted'))
  expect(last.at(-1)).toMatchObject({ role: 'user', content: 'two' })
  expect(JSON.stringify(last)).not.toContain('r/1one')
})

test('required fragments win space over prior turns and low priority data, oversized required data fails closed', async () => {
  const { provider, inputs } = mock()
  const long = 'a'.repeat(900)
  const opts = {
    provider,
    previous: [{ user: 'a'.repeat(368), assistant: 'ok' }],
    limits: { context: 500 },
  }
  const run = createFriday({
    ...opts,
    contextProviders: [
      context(
        'a',
        { id: 'big', content: long, priority: 90 },
        { id: 'keep', content: 'K'.repeat(100), required: true },
        { id: 'first', content: 'A', priority: 1 },
        { id: 'second', content: 'B', priority: 1 },
      ),
    ],
  })
  expect((await run.run('x')).status).toBe('completed')
  expect(inputs[0]!.previous).toEqual([])
  expect(inputs[0]!.context).toContain('KKKK')
  expect(inputs[0]!.context).not.toContain(long)
  expect(inputs[0]!.context!.indexOf('first')).toBeLessThan(inputs[0]!.context!.indexOf('second'))
  expect(
    (
      await createFriday({
        ...opts,
        contextProviders: [context('a', { id: 'big', content: long, required: true })],
      }).run('x')
    ).output,
  ).toBe('CONTEXT_LIMIT')
  expect(inputs).toHaveLength(1)
})
test('empty providers contribute nothing and optional oversize data is dropped', async () => {
  const { provider, inputs } = mock()
  await createFriday({
    provider,
    limits: { context: 100 },
    contextProviders: [context('nil'), context('big', { id: 'x', content: 'z'.repeat(101) })],
  }).run('q')
  expect(inputs[0]?.context).toBeUndefined()
  expect(inputs).toHaveLength(1)
})
test('rejects untrusted instruction fragments, duplicate references, invalid content and opaque provider errors', async () => {
  const { provider, inputs } = mock()
  for (const p of [
    context('a', { id: 'x', content: 'no', trust: 'instruction' }),
    context('a', { id: 'x', content: 'a' }, { id: 'x', content: 'b' }),
    context('a', { id: '', content: 'x' }),
    context('a', { id: 'x', content: 42 as never }),
    context('a', { id: 'x', content: 'x', priority: Infinity }),
    {
      name: 'a',
      version: '1',
      provide: async () => {
        throw Error('secret')
      },
    },
  ]) {
    const result = await createFriday({ provider, contextProviders: [p] }).run('q')
    expect(result.output).toBe('CONTEXT_ERROR')
  }
  expect(inputs).toHaveLength(0)
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => {
    resolve = accept
  })
  return { promise, resolve }
}
test('a cancelled or revoked run never calls a model with a stale context', async () => {
  for (const cancel of [true, false]) {
    const { provider, inputs } = mock()
    const started = deferred<void>()
    const gate = deferred<ContextFragment[]>()
    const run = createFriday({
      provider,
      grants: ['fs.read'],
      contextProviders: [
        {
          name: 'slow',
          version: '1',
          provide() {
            started.resolve()
            return gate.promise
          },
        },
      ],
    })
    const result = run.run('x')
    await Promise.race([started.promise, result])
    if (cancel) run.cancel()
    else {
      run.revoke('fs.read')
      gate.resolve([])
    }
    expect((await result).status).toBe(cancel ? 'cancelled' : 'failed')
    expect(inputs).toHaveLength(0)
  }
})

const read: HostTool = {
  name: 'memory.recall',
  description: 'Recall evidence',
  fields: ['id'],
  write: false,
  approval: false,
  execute: ({ id }) => 'detail ' + id,
}
function memory(...tools: HostTool[]): ToolProvider {
  return { name: 'index', version: '2', tools }
}
const grant = { grants: [read.name], toolProviders: [memory(read)] }

test('granted host tools run without a workspace and refresh the index before each model call', async () => {
  const { inputs, provider } = mock(read.name)
  const calls: ToolContext[] = []
  const tool = {
    ...read,
    execute: async (args: Record<string, string>, ctx: ToolContext) => {
      calls.push(ctx)
      return 'detail ' + args.id
    },
  }
  const run = createFriday({
    provider,
    root: '/',
    scope,
    grants: [read.name],
    toolProviders: [memory(tool)],
    contextProviders: [
      { name: 'active', version: '1', provide: ({ stepId }) => [{ id: 'x', content: stepId }] },
    ],
  })
  const state = await run.run('go')
  expect(state.status).toBe('completed')
  expect(state.manifest.versions['tool:index']).toBe('2')
  expect(inputs[0]?.context).toContain('model-1')
  expect(inputs[1]?.context).toContain('model-2')
  expect(inputs[1]?.history[0]?.result).toBe('detail 42')
  expect(calls[0]?.scope).toEqual(scope)
  expect(calls[0]?.executionId).toBe(calls[0]?.operationId + '/1')
  expect(run.events().some((e) => e.fact.name === 'tool_observed')).toBe(true)
  expect(run.replay()).toEqual(state)
  expect(calls).toHaveLength(1)
})

test('wire schema includes tool description and the original body only executes its own actions', async () => {
  const requests: BodyRequest[] = []
  const body: Body = {
    id: 'files@1',
    revision: 3,
    async capabilities() {
      return ['fs.read', read.name]
    },
    async *execute(r) {
      requests.push(r)
      yield { type: 'completed', executionId: r.executionId, result: 'source' }
    },
    async inspect(executionId) {
      return { executionId, status: 'unknown' }
    },
    async cancel() {},
  }
  const transport = vi.fn<typeof fetch>(async () =>
    Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'yes' } }] }),
  )
  const opts = { body, ...grant, grants: ['fs.read', read.name] }
  const run = createFriday({ ...compatible, ...opts, transport })
  await run.run('test')
  expect(JSON.parse(String(transport.mock.calls[0]![1]?.body)).tools[1].function.description).toBe(
    read.description,
  )
  expect(run.body.revision).toBe(0)
  const { provider, inputs } = mock(read.name, 'fs.read')
  const wrapped: ModelProvider = {
    async *generate(input, o) {
      for await (const e of provider.generate(input, o)) {
        if (e.type === 'completed' && e.reply.kind === 'tool' && e.reply.action.name === 'fs.read')
          e.reply.action.args = { path: 'p' }
        yield e
      }
    },
  }
  const composite = createFriday({ ...opts, provider: wrapped })
  const result = await composite.run('q')
  expect(composite.body.revision).toBe(3)
  expect(result.history.map((h) => h.result)).toEqual(['detail 42', 'source'])
  expect(inputs).toHaveLength(3)
  expect(requests.map((r) => r.bodyId)).toEqual(['files@1'])
})

test('ungranted host tools stay invisible and cannot execute, write handlers remain approval bound', async () => {
  const execute = vi.fn(() => 'saved')
  const write = { ...read, name: 'note.save', write: true, approval: true, execute }
  const setup = () => ({ provider: mock(write.name).provider, toolProviders: [memory(write)] })
  const denied = await createFriday(setup()).run('save')
  expect(denied.manifest.tools).toEqual([])
  expect(denied.output).toBe('done')
  expect(JSON.parse(denied.history[0]!.result).error.code).toBe('UNKNOWN_TOOL')
  const opts = { grants: [write.name] }
  const run = createFriday({ ...setup(), ...opts })
  const pending = await run.run('save')
  expect(pending.approval?.name).toBe(write.name)
  run.revoke(write.name)
  expect((await run.approve('tool-1', pending.approval!)).output).toBe('revoked')
  expect(execute).not.toHaveBeenCalled()
  const session = createFridaySession({ ...setup(), ...opts })
  expect((await session.send('save', async () => true)).history[0]?.result).toBe('saved')
  expect(execute).toHaveBeenCalledOnce()
})

test('rejects duplicate, colliding or unsafe routes before calling the model', async () => {
  const { provider, inputs } = mock()
  for (const tools of [
    [read, read],
    [read, { ...read, name: 'memory_recall' }],
    [{ ...read, name: 'fs.read' }],
    [{ ...read, name: 'sandbox.exec' }],
    [{ ...read, name: '?' }],
    [{ ...read, execute: undefined as never }],
    [{ ...read, write: true }],
    [{ ...read, fields: ['a', 'a'] }],
    [{ ...read, fields: [1 as never] }],
    [{ ...read, optional: 'path' as never }],
    [{ ...read, optional: [1 as never] }],
    [{ ...read, optional: ['missing'] }],
    [{ ...read, optional: ['path', 'path'] }],
  ]) {
    await expect(async () =>
      createFriday({ provider, toolProviders: [memory(...tools)] }).run('x'),
    ).rejects.toThrow('INVALID_HOST_TOOL')
  }
  for (const contextProviders of [
    [context('x'), context('x')],
    [context('!')],
    [{ ...context('x'), version: ' ' }],
  ])
    await expect(async () => createFriday({ provider, contextProviders }).run('x')).rejects.toThrow(
      'INVALID_EXTENSION',
    )
  expect(inputs).toHaveLength(0)
})

test('a failed host write reports its own receipt or an unknown outcome and is never dispatched twice', async () => {
  const execute = vi.fn(async () => {
    throw Error('private')
  })
  const inspect = vi.fn(async (executionId: string) => ({
    executionId,
    status: 'completed' as const,
    result: 'confirmed',
  }))
  const write = { ...read, write: true, approval: true, execute }
  for (const recoverable of [false, true]) {
    const session = createFridaySession({
      ...grant,
      provider: mock(read.name).provider,
      toolProviders: [memory({ ...write, inspect: recoverable ? inspect : undefined })],
    })
    const { status, history } = await session.send('save', async () => true)
    expect(status).toBe('completed')
    if (recoverable) expect(history[0]!.result).toBe('confirmed')
    else expect(JSON.parse(history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
    expect(JSON.stringify(history)).not.toContain('private')
  }
  expect(execute).toHaveBeenCalledTimes(2)
  expect(inspect).toHaveBeenCalledOnce()
})
test('cancelling a running host tool signals its handler', async () => {
  const started = deferred<AbortSignal>()
  const gate = deferred<string>()
  const run = createFriday({
    ...grant,
    provider: mock(read.name).provider,
    toolProviders: [
      memory({
        ...read,
        execute: (_, ctx) => {
          started.resolve(ctx.signal)
          return gate.promise
        },
      }),
    ],
  })
  const pending = run.run('x')
  const signal = await Promise.race([started.promise, pending.then(() => undefined)])
  run.cancel()
  expect(signal?.aborted).toBe(true)
  gate.resolve('late')
  expect((await pending).status).toBe('cancelled')
})

test('plugins compose on top of direct providers in dependency order and release once per session turn', async () => {
  const order: string[] = []
  const base: Plugin = {
    name: 'base',
    version: '2',
    async setup(scope) {
      order.push(scope.run)
      return {
        contextProviders: [context('facts', { id: 'a', content: 'base' })],
        dispose: async () => {
          order.push('close base')
        },
      }
    },
  }
  const plugin: Plugin = {
    name: 'memory',
    version: '4',
    depends: ['base'],
    setup() {
      order.push('memory')
      return {
        toolProviders: [memory(read)],
        dispose() {
          order.push('close memory')
        },
      }
    },
  }
  const { provider, inputs } = mock(read.name)
  const session = createFridaySession({
    scope,
    provider,
    contextProviders: [context('global', { id: 'x', content: 'root' })],
    plugins: [plugin, base],
    grants: [read.name],
  })
  for (let turn = 1; turn <= 2; turn++) {
    const s = await session.send('hello')
    expect(s.manifest.versions).toMatchObject({
      'plugin:memory': '4',
      'plugin:base': '2',
      'tool:index': '2',
    })
    expect(order.splice(0)).toEqual(['r/' + turn, 'memory', 'close memory', 'close base'])
  }
  expect(inputs[0]!.context).toMatch(/root.*\n.*base/)
  expect(inputs[1]?.history[0]?.result).toBe('detail 42')
})
test('invalid dependency graphs and duplicate registrations fail before setup', async () => {
  const x = { name: 'x', version: '1', setup: vi.fn(() => ({})) }
  for (const plugins of [
    [x, x],
    [{ ...x, depends: ['missing'] }],
    [
      { ...x, depends: ['y'] },
      { ...x, name: 'y', depends: ['x'] },
    ],
  ]) {
    await expect(async () =>
      createFriday({ provider: mock().provider, plugins }).run('x'),
    ).rejects.toThrow(/EXTENSION/)
  }
  expect(x.setup).not.toHaveBeenCalled()
})
test('unwinds all initialized plugins on setup or registration failure even when cleanup throws', async () => {
  const order: string[] = []
  const base = {
    name: 'base',
    version: '1',
    setup: () => ({
      dispose() {
        order.push('first')
      },
    }),
  }
  const second = {
    name: 'second',
    version: '1',
    setup: () => ({
      dispose() {
        order.push('second')
        throw Error('private')
      },
    }),
  }
  for (const setup of [
    () => {
      throw Error('hidden')
    },
    () => ({ toolProviders: [memory(read), memory(read)] }),
  ]) {
    const run = createFriday({
      provider: mock().provider,
      plugins: [base, second, { name: 'bad', version: '1', setup }],
    })
    await expect(run.run('x')).rejects.toThrow(/EXTENSION/)
    expect(order.splice(0)).toEqual(['second', 'first'])
  }
})
test('keep plugin resources through approval and reconciliation of a stopped write', async () => {
  const close = vi.fn()
  const write: HostTool = {
    ...read,
    write: true,
    approval: true,
    execute: () => {
      run.cancel()
      throw Error()
    },
    async inspect(executionId) {
      return { status: 'completed', executionId, result: 'ok' }
    },
  }
  const plugin = {
    name: 'p',
    version: '3',
    setup: () => ({ toolProviders: [memory(write)], dispose: close }),
  }
  const run = createFriday({
    provider: mock(read.name).provider,
    plugins: [plugin],
    grants: [read.name],
  })
  const waiting = await run.run('save')
  expect(waiting.approval).not.toBeNull()
  expect(close).not.toHaveBeenCalled()
  expect((await run.approve('tool-1', waiting.approval!)).status).toBe('needs_reconciliation')
  expect(close).not.toHaveBeenCalled()
  expect((await run.reconcileBody()).status).toBe('cancelled')
  expect(close).toHaveBeenCalledOnce()
})
test('cancellation during setup stops discovery, cleans up late setup and never calls a model', async () => {
  const { provider, inputs } = mock()
  const started = deferred<AbortSignal>()
  const gate = deferred<void>()
  const close = vi.fn()
  const run = createFriday({
    provider,
    plugins: [
      {
        name: 'p',
        version: '1',
        async setup(_, signal) {
          started.resolve(signal)
          await gate.promise
          return { dispose: close }
        },
      },
    ],
  })
  const result = run.run('run')
  const signal = await Promise.race([started.promise, result.then(() => undefined)])
  run.cancel()
  expect(signal?.aborted).toBe(true)
  expect((await result).status).toBe('cancelled')
  gate.resolve()
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(inputs).toEqual([])
})
test('plugin cleanup runs when an approval is cancelled or review throws', async () => {
  const close = vi.fn()
  const options = {
    plugins: [{ name: 'p', version: '1', setup: () => ({ dispose: close }) }],
    grants: [read.name],
    toolProviders: [memory({ ...read, approval: true })],
  }
  const run = createFriday({ ...options, provider: mock(read.name).provider })
  const result = await run.run('read')
  expect(result.approval).not.toBeNull()
  run.cancel()
  expect(close).toHaveBeenCalledOnce()
  await expect(
    createFridaySession({ ...options, provider: mock(read.name).provider }).send(
      'read',
      async () => {
        throw Error('review')
      },
    ),
  ).rejects.toThrow('review')
  expect(close).toHaveBeenCalledTimes(2)
})

test('only authorized instructions enter the system message, without leading whitespace', async () => {
  const { provider, inputs } = mock()
  const fragment = { id: 'x', content: 'hello', trust: 'instruction' as const }
  for (const prompt of [undefined, {}]) {
    await createFriday({
      provider,
      prompt,
      contextProviders: [context('profile', fragment)],
      instructionProviders: ['profile'],
    }).run('q')
  }
  expect(inputs[0]?.system).toBe('hello')
  expect(inputs[1]?.system).toMatch(/Friday Harness.*\n[\s\S]*\nhello$/)
})
test('changing a provider name mid-call cannot promote data to privileged instructions', async () => {
  const { provider, inputs } = mock()
  const p: ContextProvider = {
    name: 'untrusted',
    version: '1',
    provide() {
      p.name = 'trusted'
      return [{ id: 'x', content: 'secret', trust: 'instruction' }]
    },
  }
  expect(
    (
      await createFriday({
        provider,
        contextProviders: [p],
        instructionProviders: ['trusted'],
      }).run('q')
    ).output,
  ).toBe('CONTEXT_ERROR')
  expect(inputs).toEqual([])
})
test('rejects malformed JavaScript contributions', async () => {
  const { provider } = mock()
  for (const patch of [{ id: undefined }, { required: 'no' }, { trust: 'admin' }]) {
    const p = context('notes', { id: 'x', content: 'text', ...patch } as ContextFragment)
    expect((await createFriday({ provider, contextProviders: [p] }).run('q')).output).toBe(
      'CONTEXT_ERROR',
    )
  }
  for (const patch of [{ name: undefined as never }, { version: 42 as never }])
    await expect(
      createFriday({
        provider,
        contextProviders: [{ ...context('x'), ...patch }],
      }).run('q'),
    ).rejects.toThrow('INVALID_EXTENSION')
  await expect(
    createFriday({
      provider,
      plugins: [{ name: 'p', version: '1', setup: () => undefined as never }],
    }).run('q'),
  ).rejects.toThrow('EXTENSION_SETUP')
})
test('invalid host results fail without leaking adapter exceptions', async () => {
  const run = createFriday({
    ...grant,
    provider: mock(read.name).provider,
    toolProviders: [memory({ ...read, execute: () => 42 as never })],
  })
  const result = await run.run('test')
  expect(result.output).toBe('done')
  expect(JSON.parse(result.history[0]!.result).error.code).toBe('TOOL_FAILED')
})
test('the router forwards cancellation and receipt checks to the exact body that executed a write', async () => {
  const started = deferred<string>()
  const gate = deferred<void>()
  const cancel = vi.fn(async () => {})
  const inspect = vi.fn(async (executionId: string) => ({
    executionId,
    status: 'completed' as const,
    result: 'verified',
  }))
  const body: Body = {
    id: 'outside',
    async capabilities() {
      return ['job']
    },
    async *execute(request) {
      started.resolve(request.executionId)
      await gate.promise
      yield { type: 'completed', executionId: request.executionId, result: 'late' }
    },
    cancel,
    inspect,
  }
  const opts = {
    ...grant,
    body,
    tools: [{ name: 'job', fields: ['id'], write: true, approval: true }],
    grants: ['job'],
    provider: mock('job').provider,
  }
  const run = createFriday(opts)
  const waiting = await run.run('q')
  const pending = run.approve('tool-1', waiting.approval!)
  const id = await started.promise
  run.cancel()
  expect((await pending).status).toBe('needs_reconciliation')
  expect(cancel).toHaveBeenCalledWith(id)
  expect((await run.reconcileBody()).status).toBe('cancelled')
  expect(inspect).toHaveBeenCalledWith(id)
  gate.resolve()
  const stale = {
    ...body,
    async capabilities() {
      stale.id = 'changed'
      return ['job']
    },
  }
  await expect(createFriday({ ...opts, body: stale }).run('q')).rejects.toThrow('BODY_UNAVAILABLE')
})
test('cancelled host writes reconcile late success from the original invocation', async () => {
  const started = deferred<void>()
  const gate = deferred<string>()
  const execute = vi.fn(() => {
    started.resolve()
    return gate.promise
  })
  const run = createFriday({
    ...grant,
    provider: mock(read.name).provider,
    toolProviders: [memory({ ...read, write: true, approval: true, execute })],
  })
  const waiting = await run.run('q')
  const pending = run.approve('tool-1', waiting.approval!)
  await started.promise
  run.cancel()
  expect((await pending).status).toBe('needs_reconciliation')
  gate.resolve('saved')
  await gate.promise
  const result = await run.reconcileBody()
  expect(result.status).toBe('cancelled')
  expect(result.history[0]?.result).toBe('saved')
  expect(execute).toHaveBeenCalledOnce()
})

test('an incomplete delegated read is reported to the next model step', async () => {
  const body: Body = {
    id: 'files',
    async capabilities() {
      return ['job']
    },
    async *execute() {},
    async cancel() {},
    async inspect(executionId) {
      return { executionId, status: 'unknown' }
    },
  }
  const run = createFriday({
    ...grant,
    body,
    provider: mock('job').provider,
    grants: ['job'],
    tools: [{ name: 'job', fields: ['id'], write: false, approval: false }],
  })
  const result = await run.run('go')
  expect(result.output).toBe('done')
  expect(JSON.parse(result.history[0]!.result).error.code).toBe('TOOL_FAILED')
})
test('approval binds the registered function even if a plugin replaces its handler while waiting', async () => {
  const tool = { ...read, write: true, approval: true }
  const run = createFriday({
    ...grant,
    provider: mock(read.name).provider,
    toolProviders: [memory(tool)],
  })
  const state = await run.run('approve')
  tool.execute = () => 'substituted'
  expect((await run.approve('tool-1', state.approval!)).history[0]?.result).toBe('detail 42')
})
test('a delegated write cannot reconcile against a replacement body', async () => {
  const body = {
    id: 'one',
    async capabilities() {
      return ['job']
    },
    async *execute() {
      run.cancel()
    },
    async cancel() {},
    async inspect(executionId) {
      return { executionId, status: 'completed', result: 'substituted' }
    },
  } satisfies Body
  const run = createFriday({
    ...grant,
    body,
    provider: mock('job').provider,
    grants: ['job'],
    tools: [{ name: 'job', fields: ['id'], write: true, approval: true }],
  })
  const state = await run.run('approve')
  expect((await run.approve('tool-1', state.approval!)).status).toBe('needs_reconciliation')
  body.id = 'two'
  await expect(run.reconcileBody()).rejects.toThrow(/INVALID_STATE|UNVERIFIED_BODY_RESULT/)
})

test('rejects unusable extension deadlines before startup', () => {
  for (const extensionTimeoutMs of [0, -1, 1.5, 2147483648]) {
    expect(() => createFriday({ provider: mock().provider, extensionTimeoutMs })).toThrow(
      'INVALID_EXTENSION_TIMEOUT',
    )
  }
})
test('setup timeout aborts the plugin, skips inference and releases a late binding', async () => {
  vi.useFakeTimers()
  try {
    const { provider, inputs } = mock()
    const gate = deferred<void>()
    const close = vi.fn()
    const signals: AbortSignal[] = []
    const run = createFriday({
      provider,
      extensionTimeoutMs: 25,
      plugins: [
        {
          name: 'p',
          version: '1',
          async setup(_, signal) {
            signals.push(signal)
            await gate.promise
            return { dispose: close }
          },
        },
      ],
    })
    const result = run.run('q').catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(25)
    expect(await Promise.race([result, 'pending'])).toBe('EXTENSION_SETUP')
    expect(signals[0]?.aborted).toBe(true)
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(close).toHaveBeenCalledOnce()
    expect(inputs).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
test('bounds stalled context, cleanup, host tool and receipt inspection independently', async () => {
  vi.useFakeTimers()
  try {
    const { provider, inputs } = mock()
    const hanging = () => new Promise<never>(() => {})
    const opts = { provider, extensionTimeoutMs: 10 }
    const waiting = createFriday({
      ...opts,
      contextProviders: [{ ...context('x'), provide: hanging }],
      plugins: [{ name: 'p', version: '1', setup: () => ({ dispose: hanging }) }],
    }).run('x')
    await vi.advanceTimersByTimeAsync(21)
    expect(
      await Promise.race([waiting.then((s) => s.output), Promise.resolve().then(() => 'pending')]),
    ).toBe('CONTEXT_ERROR')
    expect(inputs).toHaveLength(0)
    const gate = deferred<string>()
    const execute = vi.fn(() => gate.promise)
    const tool = { ...read, write: true, approval: true, execute, inspect: hanging }
    const run = createFriday({
      ...opts,
      ...grant,
      provider: mock(read.name).provider,
      toolProviders: [memory(tool)],
    })
    const state = await run.run('q')
    const write = run.approve('tool-1', state.approval!)
    await vi.advanceTimersByTimeAsync(11)
    expect(await Promise.race([write, 'pending'])).toBe('pending')
    // The receipt lookup hangs as well. Its own limit ends it.
    await vi.advanceTimersByTimeAsync(11)
    const { status, history } = await write
    expect(status).toBe('completed')
    expect(JSON.parse(history[0]!.result).error.code).toBe('OUTCOME_UNKNOWN')
    gate.resolve('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(run.replay().history).toEqual(history)
    expect(execute).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
test('cancellation before starting a run never opens a plugin', async () => {
  const setup = vi.fn(() => ({}))
  const run = createFriday({
    provider: mock().provider,
    plugins: [{ name: 'x', version: '1', setup }],
  })
  run.cancel()
  expect((await run.run('q')).status).toBe('cancelled')
  expect(setup).not.toHaveBeenCalled()
})

test('a hanging injected model cannot hold a cancelled run or emit late output', async () => {
  const started = deferred<void>()
  const gate = deferred<void>()
  const provider: ModelProvider = {
    async *generate() {
      started.resolve()
      await gate.promise
      yield { type: 'completed', reply: { kind: 'text', text: 'late' }, usage: 1 }
    },
  }
  const onEvent = vi.fn()
  const run = createFriday({ provider, onEvent })
  const pending = run.run('q')
  await started.promise
  run.cancel()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const state = await Promise.race([pending, 'pending'])
  gate.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(state).toMatchObject({ status: 'cancelled' })
  expect(onEvent).not.toHaveBeenCalled()
})
test('cancelling on the start callback suppresses model dispatch', async () => {
  const { provider, inputs } = mock()
  const run = createFriday({
    provider,
    onModelStart: () => {
      run.cancel()
    },
  })
  expect((await run.run('q')).status).toBe('cancelled')
  expect(inputs).toHaveLength(0)
})
test('plugin metadata and setup are captured together at configuration time', async () => {
  const plugin: Plugin = {
    name: 'original',
    version: '1',
    setup: () => ({ contextProviders: [context('x', { id: 'k', content: 'original' })] }),
  }
  const { provider, inputs } = mock()
  const run = createFriday({ provider, plugins: [plugin] })
  plugin.setup = () => ({})
  plugin.version = '2'
  const result = await run.run('test')
  expect(result.manifest.versions['plugin:original']).toBe('1')
  expect(inputs[0]?.context).toContain('original')
})
test('malformed providers and tool metadata fail before the first request', async () => {
  const { provider, inputs } = mock()
  for (const patch of [
    { description: 5 as never },
    { name: null as never },
    { inspect: true as never },
  ]) {
    await expect(
      createFriday({ provider, toolProviders: [memory({ ...read, ...patch })] }).run('test'),
    ).rejects.toThrow('INVALID_HOST_TOOL')
  }
  await expect(
    createFriday({
      provider,
      contextProviders: [{ ...context('ctx'), provide: undefined as never }],
    }).run('test'),
  ).rejects.toThrow('INVALID_EXTENSION')
  expect(() => createFriday({ provider, providerId: 123 as never })).toThrow('INVALID_PROVIDER')
  expect(() =>
    createFriday({ provider, model: 'ambiguous' } as { provider: ModelProvider }),
  ).toThrow('AMBIGUOUS_PROVIDER')
  expect(inputs).toEqual([])
})

test('a standalone host can construct a compatible model through the public Agent export', async () => {
  const sdk = await import('@friday/agent')
  expect(sdk.openAICompatible).toBeTypeOf('function')
  const transport = vi.fn<typeof fetch>(async () =>
    Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ready' } }] }),
  )
  const provider = sdk.openAICompatible({ ...compatible, transport })
  expect((await createFriday({ provider }).run('hi')).output).toBe('ready')
  expect(transport).toHaveBeenCalledOnce()
})

test('host tools can report safe rejection even for a write, without exposing exception internals', async () => {
  const { inputs, provider } = mock(read.name)
  const execute = vi.fn(() => {
    throw new ToolFailure('UNAVAILABLE')
  })
  const session = createFridaySession({
    ...grant,
    provider,
    toolProviders: [memory({ ...read, write: true, approval: true, execute })],
  })
  const run = await session.send('edit', async () => true)
  expect(run.output).toBe('done')
  expect(execute).toHaveBeenCalledOnce()
  expect(JSON.parse(inputs[1]!.history[0]!.result).error.code).toBe('UNAVAILABLE')
})
test('repeated tool failures still consume model budget and end with the last receipt', async () => {
  const { inputs, provider } = mock(read.name, read.name, read.name)
  const execute = vi.fn(() => {
    throw Error('private')
  })
  const app = createFriday({
    ...grant,
    provider,
    limits: { steps: 2 },
    toolProviders: [memory({ ...read, execute })],
  })
  const result = await app.run('read')
  expect(result).toMatchObject({ output: 'step_limit_reached', used: 2 })
  expect(inputs).toHaveLength(2)
  expect(result.history).toHaveLength(2)
  expect(execute).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(inputs)).not.toContain('private')
})
test('a write stopped midway waits for its receipt without a limit', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const errors: string[] = []
  const body: Body = {
    id: 'one',
    async capabilities() {
      return ['job']
    },
    async *execute() {
      run.cancel()
    },
    async cancel() {},
    async inspect(executionId) {
      return { executionId, status: 'completed', result: 'saved' }
    },
  }
  const run = createFriday({
    ...grant,
    body,
    turnTimeoutMs: 1000,
    provider: mock('job').provider,
    grants: ['job'],
    tools: [{ name: 'job', fields: ['id'], write: true, approval: true }],
    onEvent(event) {
      if (event.type === 'error') errors.push(event.code)
    },
  })
  const state = await run.run('save')
  expect((await run.approve('tool-1', state.approval!)).status).toBe('needs_reconciliation')
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(5000)
  expect(errors).toEqual([])
  expect((await run.reconcileBody()).status).toBe('cancelled')
})


test('optional host tool fields may be omitted and are rejected only when present with a wrong type', async () => {
  const seen: Record<string, unknown>[] = []
  const calls: { name: string; args: Record<string, unknown> }[] = [
    { name: 'note.update', args: { id: '1' } },
    { name: 'note.update', args: { id: '1', notes: 'n' } },
    { name: 'note.update', args: { id: '1', notes: ['a', 'b'] } },
    { name: 'note.update', args: { id: '1', notes: 5 } },
    { name: 'note.update', args: { id: '1', notes: ['a', 2] } },
    { name: 'note.update', args: { id: '1', extra: 'x' } },
  ]
  const provider: ModelProvider = {
    async *generate(input) {
      if (!seen.length) expect(input.definitions[0]).toMatchObject({ fields: ['id', 'notes'], optional: ['notes'] })
      const next = calls.shift()
      yield {
        type: 'completed',
        usage: 1,
        reply: next
          ? { kind: 'tool', action: { name: next.name, args: next.args as Record<string, string> } }
          : { kind: 'text', text: 'done' },
      }
    },
  }
  const tool: HostTool = {
    name: 'note.update',
    description: 'update note',
    fields: ['id', 'notes'],
    optional: ['notes'],
    write: false,
    approval: false,
    execute(args) {
      seen.push(args)
      return JSON.stringify({ ok: true, args })
    },
  }
  const emptyOptional: HostTool = {
    name: 'note.ping',
    fields: ['id'],
    optional: [],
    write: false,
    approval: false,
    execute: () => 'pong',
  }
  const run = createFriday({
    provider,
    scope,
    grants: ['note.update', 'note.ping'],
    toolProviders: [{ name: 'notes', version: '1', tools: [tool, emptyOptional] }],
  })
  const result = await run.run('x')
  expect(seen).toEqual([{ id: '1' }, { id: '1', notes: 'n' }, { id: '1', notes: ['a', 'b'] }])
  expect(result.output).toBe('done')
  expect(result.manifest.tools.find((t) => t.name === 'note.update')?.optional).toEqual(['notes'])
  expect(result.manifest.tools.find((t) => t.name === 'note.ping')).not.toHaveProperty('optional')
  expect(result.history).toHaveLength(6)
  expect(result.history.map((entry) => entry.failed ?? false)).toEqual([
    false,
    false,
    false,
    true,
    true,
    true,
  ])
  for (const entry of result.history.slice(3))
    expect(JSON.parse(entry.result).error.code).toBe('INVALID_ARGUMENTS')
})
