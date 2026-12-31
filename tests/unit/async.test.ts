import { test, expect } from 'vitest'
import { MemoryStore } from '@friday/memory'
import { coordinator, asyncCoordinator, journal, type AsyncPorts } from '@friday/runtime'
import { compileContext } from '@friday/harness'
import type { Reply, ModelEvent } from '@friday/protocol'
const manifest = { digest: 'd', versions: {}, tools: [], skills: [] }
const limits = { steps: 4, tokens: 40, reserve: 10, retries: 1, context: 1000 }
const done: ModelEvent = { type: 'completed', reply: { kind: 'text', text: 'hello' }, usage: 2 }
function setup(generate: AsyncPorts['model']['generate'], onEvent?: AsyncPorts['onEvent']) {
  const log = journal(new MemoryStore(), {
    tenant: 'a',
    workspace: 'w',
    principal: 'p',
    session: 's',
    run: '1',
  })
  const run = asyncCoordinator(log, {
    model: { generate },
    onEvent,
    context: compileContext,
    strategy: (x) => x,
    execute: () => '',
    allowed: () => true,
  })
  run.start('hi', manifest, limits)
  return run
}
test('await a model and separate transient output from committed results', async () => {
  const seen: ModelEvent[] = []
  const run = setup(
    async function* (input) {
      expect(input.definitions).toEqual([])
      yield { type: 'text.delta', text: 'he' }
      yield done
    },
    (e) => seen.push(e),
  )
  expect(await run.drain()).toMatchObject({ output: 'hello', used: 2 })
  expect(seen.map((e) => e.type)).toEqual(['text.delta', 'completed'])
  expect(run.events()).toHaveLength(3)
  expect(run.replay().output).toEqual('hello')
})
test('cancel an in-flight call and ignore late responses', async () => {
  let signal: AbortSignal | undefined
  let release!: () => void
  const wait = new Promise<void>((r) => {
    release = r
  })
  const run = setup(async function* (_, opts) {
    signal = opts.signal
    await wait
    yield done
  })
  const flight = run.drain()
  expect(signal?.aborted).toBe(false)
  await expect(run.drain()).rejects.toThrow('BUSY')
  run.cancel()
  expect(signal?.aborted).toBe(true)
  release()
  expect((await flight).status).toBe('cancelled')
  expect(run.events().at(-1)?.fact.name).toBe('cancelled')
})
test('bounded transient retry, permanent failure, missing result and sanitized provider fault', async () => {
  let calls = 0
  const run = setup(async function* () {
    if (++calls === 1) yield { type: 'error', code: 'rate_limit', retryable: true }
    else yield done
  })
  expect((await run.drain()).output).toBe('hello')
  expect(calls).toBe(2)
  const denied = setup(async function* () {
    yield { type: 'error', code: 'unauthorized', retryable: false }
  })
  expect((await denied.drain()).output).toBe('unauthorized')
  const missing = setup(async function* () {})
  expect((await missing.drain()).output).toBe('incomplete_response')
  const broken = setup(async function* () {
    throw Error('secret')
  })
  expect((await broken.drain()).output).toBe('provider_error')
  expect(JSON.stringify(broken.events())).not.toContain('secret')
})
test('pause between steps, resume and dispatch tool observations', async () => {
  const log = journal(new MemoryStore(), {
    tenant: 'a',
    workspace: 'w',
    principal: 'p',
    session: 's',
    run: '2',
  })
  let count = 0
  const run = asyncCoordinator(log, {
    model: {
      async *generate() {
        if (count++ === 0)
          yield {
            type: 'completed',
            usage: 1,
            reply: { kind: 'tool', action: { name: 'read', args: {} } },
          }
        else yield done
      },
    },
    context: compileContext,
    strategy: (x) => x,
    execute: () => 'file',
    allowed: () => true,
  })
  run.start(
    'read',
    { ...manifest, tools: [{ name: 'read', fields: [], write: false, approval: false }] },
    limits,
  )
  expect(run.pause().status).toBe('paused')
  expect((await run.resume()).history[0]?.result).toBe('file')
  expect(run.replay().status).toBe('completed')
})

test.each(['sync', 'async'])(
  'a throwing %s inline read returns one safe result to the model',
  async (kind) => {
    const log = journal(new MemoryStore(), {
      tenant: 'a',
      workspace: 'w',
      principal: 'p',
      session: 's',
      run: 'tool',
    })
    const base = {
      context: compileContext,
      strategy: (x: Reply) => x,
      allowed: () => true,
      execute: () => {
        throw Error('secret')
      },
    }
    let calls = 0
    function next() {
      const reply: Reply =
        ++calls === 1
          ? { kind: 'tool', action: { name: 'read', args: {} } }
          : { kind: 'text', text: 'recovered' }
      return { reply, usage: 1 }
    }
    const run =
      kind === 'sync'
        ? coordinator(log, { ...base, model: { call: next }, onSettled: () => {} })
        : asyncCoordinator(log, {
            ...base,
            model: {
              async *generate() {
                yield { type: 'completed', ...next() }
              },
            },
          })
    run.start(
      'go',
      { ...manifest, tools: [{ name: 'read', fields: [], write: false, approval: false }] },
      limits,
    )
    const state = await run.drain()
    expect(state.output).toBe('recovered')
    expect(JSON.parse(state.history[0]!.result).error.code).toBe('TOOL_FAILED')
    expect(JSON.stringify(state)).not.toContain('secret')
  },
)
