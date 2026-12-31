import { expect, test, vi } from 'vitest'
import {
  createContextArchive,
  createFriday,
  createFridaySession,
  explainFailure,
  type AgentOptions,
  type ChatInput,
  type CompactionEvent,
  type ContextArchive,
  type ContextProvider,
  type ModelEvent,
  type ModelProvider,
  type Reply,
  type ToolProvider,
} from '@friday/agent'

const scope = { tenant: 'local', workspace: 'w', principal: 'p', session: 's', run: 'r' }
const text = (value: string): Reply => ({ kind: 'text', text: value })
const call = (name: string, args: Record<string, string>): Reply => ({
  kind: 'tool',
  action: { name, args },
})
const limits = { context: 10000, tokens: 10_000_000, reserve: 100, steps: 1000 }

type Condense = (input: ChatInput, signal: AbortSignal) => AsyncIterable<ModelEvent> | string
function model(
  reply: (input: ChatInput, step: number) => Reply,
  condense: Condense = (_, __) => 'note',
) {
  const inputs: ChatInput[] = []
  const notes: ChatInput[] = []
  const provider: ModelProvider = {
    async *generate(input, { signal }) {
      if (input.purpose === 'compaction') {
        notes.push(structuredClone(input))
        const result = condense(input, signal)
        if (typeof result !== 'string') yield* result
        else {
          yield { type: 'text.delta', text: result }
          yield { type: 'completed', usage: 7, reply: text(result) }
        }
        return
      }
      inputs.push(structuredClone(input))
      yield { type: 'completed', usage: 1, reply: reply(input, inputs.length) }
    },
  }
  return { provider, inputs, notes }
}
function reader(sizes: readonly number[]): ToolProvider {
  let index = 0
  return {
    name: 'reader',
    version: '1',
    tools: [
      {
        name: 'data.read',
        fields: ['key'],
        write: false,
        approval: false,
        execute: ({ key }) => `${key}:` + 'x'.repeat(sizes[index++ % sizes.length]!),
      },
    ],
  }
}
const reads = (count: number) => (_: ChatInput, step: number) =>
  step <= count ? call('data.read', { key: 'k' + step }) : text('done')
function options(provider: ModelProvider, extra: Partial<AgentOptions> = {}) {
  return { provider, scope, grants: ['data.read'], limits, ...extra } as AgentOptions
}
const directory: ContextProvider = {
  name: 'memory',
  version: '1',
  provide: () => [{ id: 'directory', content: 'y'.repeat(90), required: true }],
}
const cost = (input: ChatInput) =>
  input.prompt.length +
  (input.system ?? '').length +
  (input.context ?? '').length +
  JSON.stringify(input.previous ?? []).length

test('a required fragment always fits beside a long tool history, with and without an archive', async () => {
  const sizes = [2697, 900, 6100, 4800, 350, 8000, 1200, 5200, 3100, 90, 7000]
  for (const archive of [undefined, createContextArchive()])
    for (let jitter = 0; jitter < 40; jitter++) {
      const m = model(reads(22))
      const state = await createFriday(
        options(m.provider, {
          archive,
          contextProviders: [directory],
          toolProviders: [reader(sizes.map((n) => n + jitter * 7))],
          limits: { ...limits, context: 24576 },
        }),
      ).run('long task')
      expect(state.output).toBe('done')
      for (const input of m.inputs) {
        expect(cost(input)).toBeLessThanOrEqual(24576)
        expect(input.context).toContain('memory:directory')
      }
    }
})

test('without an archive, history yields to a required fragment but the fragment still has a limit', async () => {
  const run = (size: number) => {
    const m = model(reads(3))
    const big: ContextProvider = {
      ...directory,
      provide: () => [{ id: 'big', content: 'z'.repeat(size), required: true }],
    }
    return createFriday(
      options(m.provider, { contextProviders: [big], toolProviders: [reader([500])] }),
    )
      .run('x')
      .then((state) => ({ state, m }))
  }
  const fits = await run(9000)
  expect(fits.state.output).toBe('done')
  expect(fits.m.inputs.at(-1)!.history.length).toBeLessThan(3)
  // The fragment fits alone but leaves no room for even an empty history.
  const base = fits.m.inputs[0]!.prompt.length - 2
  const wrapper = fits.m.inputs[0]!.context!.length - 9000
  expect((await run(10000 - base - wrapper)).state.output).toBe('CONTEXT_LIMIT')
  const edge = await run(10000 - base - wrapper - 2)
  expect(edge.state.output).toBe('done')
  for (const input of edge.m.inputs) expect(input.history).toEqual([])
  expect((await run(20000)).m.inputs).toHaveLength(0)
})

test('old tool output is shortened first, without a model call, and the original stays readable', async () => {
  const archive = createContextArchive()
  const events: CompactionEvent[] = []
  const m = model((_, step) =>
    step <= 4
      ? call('data.read', { key: 'k' + step })
      : step === 5
        ? call('context.recall', { ref: 'msg#2' })
        : text('done'),
  )
  const state = await createFriday(
    options(m.provider, {
      archive,
      prompt: {},
      onCompaction: (e) => events.push(e),
      toolProviders: [reader([4000, 1000, 1000, 2500])],
    }),
  ).run('go')
  expect(state.output).toBe('done')
  expect(m.notes).toEqual([])
  expect(events).toEqual([])
  // Recall is offered only once something was condensed.
  expect(m.inputs.map((i) => i.tools.includes('context.recall'))).toEqual([
    false,
    false,
    false,
    false,
    true,
    true,
  ])
  expect(m.inputs[0]!.definitions.map((t) => t.name)).toEqual(['data.read'])
  for (const { system } of m.inputs) expect(system).toContain('Available tools include data_read.')
  const [first, second] = m.inputs[4]!.history
  expect(first!.result).toContain('characters omitted. Read msg#2 with context.recall.]')
  expect(first!.result.length).toBeLessThan(500)
  expect(second!.result).toContain('Read msg#3')
  expect(m.inputs[4]!.history.at(-1)!.result).toHaveLength(2503)
  // The journal keeps every original. Only the request is shorter.
  expect(state.history[0]!.result).toHaveLength(4003)
  expect(state.history[4]!.result).toContain('msg#2 tool\ndata.read {"key":"k1"}\nk1:xxx')
  expect(archive.messages(1, 99).map((x) => x.role)).toEqual([
    'user',
    ...Array(5).fill('tool'),
    'assistant',
  ])
})

test('a full context becomes a first-level block and keeps the request and recent text verbatim', async () => {
  const archive = createContextArchive()
  const events: CompactionEvent[] = []
  const deltas = vi.fn()
  const m = model(reads(30), () => '已完成 A。待办 B（msg#3）。')
  const run = createFriday(
    options(m.provider, {
      archive,
      onEvent: deltas,
      onCompaction: (e) => events.push(e),
      toolProviders: [reader([900])],
    }),
  )
  const state = await run.run('整理资料')
  expect(state.output).toBe('done')
  const last = m.inputs.at(-1)!
  expect(last.user).toBe('整理资料')
  expect(last.context).toContain('已完成 A。待办 B（msg#3）。')
  expect(last.context).toContain('B#1 (level 1, msg#1-')
  expect(last.history.at(-1)!.action.args.key).toBe('k30')
  for (const input of m.inputs) expect(cost(input)).toBeLessThanOrEqual(limits.context)
  const note = m.notes[0]!
  expect(note).toMatchObject({ definitions: [], history: [], maxOutput: 1000 })
  expect(note.system).toContain('main language of the source')
  expect(note.user).toMatch(/^msg#1 user\n整理资料\n\nmsg#2 tool\ndata\.read/)
  // The agent announces the work in a system message. The summary never reaches the display.
  expect(deltas.mock.calls.some(([e]) => e.type === 'text.delta')).toBe(false)
  const shown = deltas.mock.calls.flatMap(([e]) => (e.type === 'system' ? [e.text] : []))
  expect(new Set(shown)).toEqual(new Set(['对话较长，正在压缩较早的内容…']))
  expect(archive.messages(1, 99).some((x) => x.content.includes('正在压缩'))).toBe(false)
  expect(events.slice(0, 3)).toEqual([
    { type: 'started' },
    { type: 'usage', usage: 7 },
    { type: 'committed', block: 1, level: 1, from: 1, to: expect.any(Number), summary: true },
  ])
  // Every token is counted against the same run budget.
  expect(state.used).toBe(31 + 7 * m.notes.length)
  expect(run.events().some((e) => e.fact.name === 'context_compacted')).toBe(true)
  expect(run.replay()).toEqual(state)
})

function inspect(archive: ContextArchive) {
  const blocks = [...archive.blocks()].sort((a, b) => a.from - b.from)
  blocks.forEach((b, i) => {
    if (i) {
      expect(b.from).toBe(blocks[i - 1]!.to + 1)
      expect(b.level).toBeLessThanOrEqual(blocks[i - 1]!.level)
    } else expect(b.from).toBe(1)
  })
  return blocks
}
test('hundreds of turns stay bounded, ordered by level and traceable to every original message', async () => {
  const archive = createContextArchive()
  let turn = 0
  const m = model(() => text(`answer ${turn} ` + 'a'.repeat(300)))
  const session = createFridaySession(
    options(m.provider, { archive, limits: { ...limits, context: 12000 } }),
  )
  for (turn = 1; turn <= 600; turn++) {
    expect((await session.send(`question ${turn} ` + 'q'.repeat(300))).status).toBe('completed')
    const blocks = inspect(archive)
    for (const level of new Set(blocks.map((b) => b.level)))
      expect(blocks.filter((b) => b.level === level).length).toBeLessThanOrEqual(3)
  }
  const blocks = inspect(archive)
  expect(blocks[0]!.level).toBeGreaterThan(3)
  expect(blocks.length).toBeLessThan(15)
  expect(archive.messages(1, Infinity)).toHaveLength(1200)
  // The newest pair and the first message are both still reachable.
  expect(m.inputs.at(-1)!.previous!.at(-1)!.user).toContain('question 599')
  expect(archive.messages(1, 1)[0]!.content).toContain('question 1 ')
  const lineage = (id: number): number[] => {
    const block = archive.block(id)!
    return block.sources.length ? block.sources.flatMap(lineage) : [block.from, block.to]
  }
  const edges = lineage(blocks[0]!.id)
  expect(edges[0]).toBe(1)
  expect(edges.at(-1)).toBe(blocks[0]!.to)
  for (let i = 2; i < edges.length; i += 2) expect(edges[i]).toBe(edges[i - 1]! + 1)
})

test('an oversized summary area makes the oldest block absorb its neighbour', async () => {
  const archive = createContextArchive()
  // Each note fills its budget, so three per level exceed a quarter of the window.
  const m = model(
    () => text('a'.repeat(400)),
    ({ system }) => 'n'.repeat(system!.startsWith('Merge') ? 300 : 620),
  )
  const session = createFridaySession(options(m.provider, { archive }))
  for (let i = 0; i < 300; i++) await session.send('q'.repeat(400))
  const blocks = inspect(archive)
  expect(blocks.reduce((n, b) => n + b.content.length, 0)).toBeLessThanOrEqual(2500)
  expect(blocks.length).toBeGreaterThan(1)
})

test('a long note is sent back twice, then cut to its budget', async () => {
  for (const [replies, expected] of [
    [['L'.repeat(3000), 'M'.repeat(2000), 'short'], 'short'],
    [['L'.repeat(3000), 'ok'], 'ok'],
    [
      ['L'.repeat(3000), 'M'.repeat(2000), 'N'.repeat(1500)],
      /^N+\n\[875 characters omitted\.\]\nN+$/,
    ],
    [['L'.repeat(3000), '', ''], /^L+\n\[2375 characters omitted\.\]\nL+$/],
  ] as const) {
    const archive = createContextArchive()
    const queue = [...replies]
    const m = model(reads(30), () => queue.shift() ?? 'note')
    await createFriday(options(m.provider, { archive, toolProviders: [reader([900])] })).run('go')
    expect(m.notes[1]!.system).toContain('Shorten this note.')
    expect(archive.block(1)!.content).toMatch(expected)
  }
})

test('a failing or unaffordable summary falls back to an excerpt and the task continues', async () => {
  const failures: Condense[] = [
    async function* () {
      yield { type: 'error', code: 'http_500', retryable: true }
    },
    async function* () {
      throw Error('offline')
    },
    async function* () {
      yield { type: 'completed', usage: 5, reply: call('data.read', { key: 'x' }) }
    },
    async function* () {
      yield { type: 'completed', usage: -1, reply: text(' ') }
    },
    async function* () {
      yield { type: 'reasoning.delta', text: 'hm' }
    },
  ]
  for (const failure of failures) {
    const archive = createContextArchive()
    const events: CompactionEvent[] = []
    const m = model(reads(60), failure)
    const state = await createFriday(
      options(m.provider, {
        archive,
        onCompaction: (e) => events.push(e),
        toolProviders: [reader([900])],
      }),
    ).run('go')
    expect(state.output).toBe('done')
    expect(archive.block(1)!.content).toContain('No summary was written.\nmsg#1 user\ngo')
    // One attempt per compaction. A dead endpoint is not asked again for the merges.
    const started = events.filter((e) => e.type === 'started').length
    expect(m.notes).toHaveLength(started)
    expect(events.filter((e) => e.type === 'committed').every((e) => !e.summary)).toBe(true)
    inspect(archive)
    for (const input of m.inputs) expect(cost(input)).toBeLessThanOrEqual(limits.context)
  }
  const archive = createContextArchive()
  const m = model(reads(30))
  const start = vi.fn()
  const state = await createFriday(
    options(m.provider, {
      archive,
      onModelStart: start,
      toolProviders: [reader([900])],
      limits: { ...limits, reserve: 1, tokens: 31 },
    }),
  ).run('go')
  expect(state.output).toBe('done')
  expect(m.notes).toEqual([])
  expect(start).toHaveBeenCalledTimes(31)
  expect(archive.block(1)!.content).toContain('Automatic excerpt.')
})

test('the newest result and long arguments are shortened to fit, and an oversized request is refused', async () => {
  const archive = createContextArchive()
  const m = model((_, step) =>
    step === 1 ? call('data.read', { key: '键😀'.repeat(20000) }) : text('done'),
  )
  const state = await createFriday(
    options(m.provider, { archive, toolProviders: [reader([90000])] }),
  ).run('go')
  expect(state.output).toBe('done')
  const [entry] = m.inputs[1]!.history
  expect(cost(m.inputs[1]!)).toBeLessThanOrEqual(limits.context)
  expect(entry!.result).toContain('Read msg#2 with context.recall.')
  for (const value of [entry!.action.args.key!, entry!.result])
    expect(value).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    )
  const refused = model(() => text('no'))
  const wide = createFriday(options(refused.provider, { archive: createContextArchive() }))
  expect((await wide.run('u'.repeat(20000))).output).toBe('CONTEXT_LIMIT')
  expect(refused.inputs).toEqual([])
  // A request that fits, but leaves no usable room for its own tool result.
  const tight = model(reads(1))
  const narrow = createFriday(
    options(tight.provider, { archive: createContextArchive(), toolProviders: [reader([5000])] }),
  )
  expect((await narrow.run('u'.repeat(9450))).output).toBe('CONTEXT_LIMIT')
})

test('recall pages originals, follows lineage and rejects anything it cannot resolve', async () => {
  const archive = createContextArchive()
  archive.append({ role: 'user', content: 'u'.repeat(3000) })
  archive.append({ role: 'assistant', turn: 1, content: 'fine' })
  const block = { level: 1, sources: [], tools: [], content: 'first' }
  archive.commit({ ...block, from: 1, to: 1 })
  archive.commit({ ...block, from: 2, to: 2 })
  archive.commit({ ...block, level: 2, from: 1, to: 2, sources: [1, 2], content: 'both' })
  const refs = ['B#3', 'msg#1', 'msg#1@1250', 'msg#1-msg#2@2500', 'B#1', 'B#9', 'msg#7', 'latest']
  const m = model((_, step) =>
    step <= refs.length ? call('context.recall', { ref: refs[step - 1]! }) : text('done'),
  )
  const state = await createFriday(options(m.provider, { archive })).run('go')
  const results = state.history.map((h) => h.result)
  expect(results[0]).toBe('B#3 (level 2, msg#1-2)\nMerged from B#1, B#2\nboth')
  expect(results[1]).toMatch(/^msg#1 user\nu+\n\[Continue with msg#1@1250\]$/)
  expect(results[2]).toMatch(/^u+\n\[Continue with msg#1@2500\]$/)
  expect(results[3]).toMatch(/^u+\n\nmsg#2 assistant\nfine$/)
  expect(results[4]).toBe('B#1 (level 1, msg#1-1)\nfirst')
  expect(results.slice(5).map((r) => JSON.parse(r).error.code)).toEqual([
    'NOT_FOUND',
    'NOT_FOUND',
    'INVALID_ARGUMENTS',
  ])
})

test('withdrawing a tool hides its output from blocks, summaries and recall', async () => {
  const archive = createContextArchive()
  archive.append({ role: 'user', content: 'old' })
  for (let i = 0; i < 3; i++)
    archive.append({ role: 'tool', turn: 1, tool: 'secret.read', content: 'SECRET' })
  archive.append({ role: 'assistant', turn: 1, content: 'a'.repeat(6000) })
  const block = { level: 1, sources: [], content: 'SECRET' }
  archive.commit({ ...block, from: 1, to: 1, tools: [] })
  for (const id of [2, 3, 4]) archive.commit({ ...block, from: id, to: id, tools: ['secret.read'] })
  const refs = ['B#2', 'msg#2-3']
  const m = model((_, step) =>
    step <= 2 ? call('context.recall', { ref: refs[step - 1]! }) : text('b'.repeat(4000)),
  )
  const session = createFridaySession(options(m.provider, { archive }))
  const state = await session.send('go')
  expect(state.history.map((h) => JSON.parse(h.result).error.code)).toEqual([
    'NOT_FOUND',
    'NOT_FOUND',
  ])
  expect(m.inputs[0]!.context).toContain('B#1 ')
  expect(m.inputs[0]!.context).not.toContain('B#2')
  await session.send('next')
  // The merge covering hidden blocks is left alone rather than sent to the model.
  expect(JSON.stringify(m.notes)).not.toContain('SECRET')
  expect(archive.blocks()).toHaveLength(5)

  const hidden = createContextArchive()
  hidden.append({ role: 'user', content: 'old' })
  const pause = model(reads(20))
  const run = createFriday(
    options(pause.provider, {
      archive: hidden,
      toolProviders: [reader([900])],
      onToolResult: () => {
        if (pause.inputs.length === 5) run.revoke('data.read')
      },
    }),
  )
  await run.run('go')
  expect(pause.inputs.at(-1)!.history).toEqual([])
})

test('a withdrawn result inside the condensed range never reaches the summary', async () => {
  const archive = createContextArchive()
  archive.append({ role: 'user', content: 'u' })
  archive.commit({ level: 1, from: 1, to: 1, sources: [], tools: [], content: 'start' })
  archive.append({ role: 'tool', turn: 1, tool: 'gone', content: 'x' })
  const m = model((_, step) => (step === 1 ? call('data.read', { key: 'k' }) : text('ok')))
  // Only the withdrawn result lies between the last block and this large answer.
  archive.append({ role: 'assistant', turn: 1, content: 'z'.repeat(8800) })
  await createFriday(options(m.provider, { archive, toolProviders: [reader([10])] })).run('go')
  expect(m.notes[0]!.user).not.toContain('gone')
  expect(archive.block(2)).toMatchObject({ from: 2, to: 3, tools: [] })
})

test('cancelling during a summary commits nothing and late text is ignored', async () => {
  const archive = createContextArchive()
  let release = () => {}
  const events: CompactionEvent[] = []
  const m = model(reads(30), async function* () {
    run.cancel()
    await new Promise<void>((resolve) => (release = resolve))
    yield { type: 'completed', usage: 1, reply: text('late') }
  })
  const run = createFriday(
    options(m.provider, {
      archive,
      onCompaction: (e) => events.push(e),
      toolProviders: [reader([900])],
    }),
  )
  expect((await run.run('go')).status).toBe('cancelled')
  release()
  await new Promise((resolve) => setImmediate(resolve))
  expect(archive.blocks()).toEqual([])
  expect(events).toEqual([{ type: 'started' }])
})

test('an archive replaces previous turns, survives a new session and cannot undo an answer', async () => {
  const archive = createContextArchive()
  const m = model(() => text('fine'))
  expect(() => createFriday(options(m.provider, { archive, previous: [] }))).toThrow(
    'AMBIGUOUS_HISTORY',
  )
  await createFridaySession(options(m.provider, { archive })).send('first')
  await createFridaySession(options(m.provider, { archive })).send('second')
  expect(m.inputs[1]!.previous).toEqual([{ user: 'first', assistant: 'fine' }])
  const broken = { ...archive, append: () => { throw Error('disk full') } } // prettier-ignore
  const state = await createFriday(options(m.provider, { archive: broken })).run('third')
  expect(state).toMatchObject({ status: 'completed', output: 'fine' })
  // Optional fragments use what is left, ahead of the condensed history.
  archive.commit({ level: 1, from: 1, to: 2, sources: [], tools: [], content: 'BLOCK' })
  const hint: ContextProvider = {
    ...directory,
    provide: () => [
      { id: 'note', content: 'HINT' },
      { id: 'big', content: 'x'.repeat(20000) },
    ],
  }
  await createFriday(options(m.provider, { archive, contextProviders: [hint] })).run('fourth')
  expect(m.inputs.at(-1)!.context).toMatch(
    /^Reference data only.*\n.*HINT.*\nEarlier messages[^]*BLOCK$/,
  )
})

test.each(['finishes', 'closes', 'is cancelled'])(
  'the notice grows during a slow summary until it %s',
  async (end) => {
    vi.useFakeTimers()
    try {
      let release = () => {}
      const m = model(reads(30), async function* () {
        await new Promise<void>((resolve) => (release = resolve))
        yield { type: 'completed', usage: 1, reply: text('note') }
      })
      const shown: string[] = []
      let closed = false
      const run = createFriday(
        options(m.provider, {
          archive: createContextArchive(),
          toolProviders: [reader([900])],
          onEvent(event) {
            if (event.type !== 'system') return
            if (closed) throw Error('closed')
            shown.push(event.text)
          },
        }),
      )
      const result = run.run('go')
      await vi.waitFor(() => expect(shown).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(20000)
      const opening = ['This conversation is long. Condensing older content…', '…', '…']
      expect(shown).toEqual(opening)
      closed = end === 'closes'
      if (end === 'is cancelled') run.cancel()
      if (end !== 'finishes') {
        await vi.advanceTimersByTimeAsync(20000)
        // Only the limit of a turn that still runs is left.
        expect(vi.getTimerCount()).toBe(end === 'closes' ? 1 : 0)
      }
      release()
      const answer = setInterval(() => release(), 1)
      await vi.advanceTimersByTimeAsync(1000)
      clearInterval(answer)
      const state = await result
      expect(vi.getTimerCount()).toBe(0)
      if (end === 'finishes') expect(shown.slice(0, 4)).toEqual([...opening, opening[0]])
      else expect(shown).toEqual(opening)
      expect(state.status).toBe(end === 'is cancelled' ? 'cancelled' : 'completed')
    } finally {
      vi.useRealTimers()
    }
  },
)

test('explains every failure in the language of the request and warns after a possible action', () => {
  const say = (code: string) => explainFailure(code, '你好')
  expect(say('denied')).toBe('已拒绝此操作。')
  expect(say('CONTEXT_LIMIT')).toContain('上下文已满')
  for (const [code, text] of [
    ['http_401', '认证失败'],
    ['http_403', '认证失败'],
    ['http_429', '限流'],
    ['http_408', '超时'],
    ['http_504', '超时'],
    ['http_503', '暂时不可用'],
    ['http_404', '拒绝了请求'],
    ['transport_error', '无法连接'],
  ])
    expect(say(code!)).toContain(text)
  // An unknown code is never shown, even one that names an object member.
  for (const code of ['provider_error', 'constructor', 'secret'])
    expect(say(code)).toBe('本轮执行失败。')
  expect(explainFailure('denied', 'hello')).toBe('The action was declined.')
  expect(explainFailure('timeout', '你好', true)).toMatch(/重试。操作可能已执行。请先检查结果。$/)
  expect(explainFailure('timeout', 'hello', true)).toMatch(/later\. An action may have completed\./)
})

test('a turn that stops early leaves its work to the next one, which can recall the originals', async () => {
  const archive = createContextArchive()
  const broken = model((_, step) => {
    if (step > 3) throw Error('offline')
    return call('data.read', { key: 'k' + step })
  })
  const extra = { archive, toolProviders: [reader([900])] }
  const failed = await createFriday(options(broken.provider, extra)).run('build the site')
  expect(failed).toMatchObject({ status: 'failed', output: 'provider_error' })
  const next = model((_, step) =>
    step === 1 ? call('context.recall', { ref: 'msg#4' }) : text('done'),
  )
  const state = await createFriday(options(next.provider, extra)).run('continue')
  const [{ user, assistant }] = next.inputs[0]!.previous as [{ user: string; assistant: string }]
  expect(user).toBe('build the site')
  expect(assistant).toMatch(/^\[Note from the host.*Reason: This turn failed\./)
  expect(assistant).toContain('It made 3 tool calls, msg#2-4.')
  expect(assistant).toContain('data.read {"key":"k3"}')
  expect(next.inputs[0]!.tools).toContain('context.recall')
  expect(state.history[0]!.result).toContain('k3:' + 'x'.repeat(900))
  // An answered turn goes back to being just its question and answer.
  const last = model(() => text('ok'))
  await createFriday(options(last.provider, extra)).run('more')
  expect(last.inputs[0]!.previous!.at(-1)).toEqual({ user: 'continue', assistant: 'done' })
})
test('a stopped turn names its reason and the call it interrupted', async () => {
  const tool = (wait: Promise<string>, write: boolean) => ({
    name: 'jobs',
    version: '1',
    tools: [{ name: 'data.read', fields: ['key'], write, approval: write, execute: () => wait }],
  })
  const never = new Promise<string>(() => {})
  const note = async (extra: Partial<AgentOptions>, stop?: 'cancel') => {
    const archive = createContextArchive()
    const run = createFriday(options(model(reads(1)).provider, { archive, ...extra }))
    let state = run.run('go')
    if (extra.toolProviders) {
      const { approval } = await state
      state = run.approve('tool-1', approval!)
    }
    if (stop) run.cancel()
    await state
    return archive.messages(1, 9).at(-1)!.content
  }
  expect(await note({ limits: { ...limits, steps: 0 } })).toMatch(
    /Reason: .*step limit.*\nNo tool call finished\.\]$/,
  )
  expect(await note({ toolProviders: [tool(never, true)] }, 'cancel')).toMatch(
    /Reason: The turn was cancelled\.\nStopped while running, outcome unknown: data\.read \{"key":"k1"\}/,
  )
  expect(await note({ toolProviders: [tool(never, true)], turnTimeoutMs: 30 })).toMatch(
    /Reason: .*time limit.*\nStopped while running/,
  )
})
test('a long stopped turn is noted within bounds and without output that is no longer allowed', async () => {
  const archive = createContextArchive()
  const m = model((_, step) => {
    if (step > 60) throw Error('offline')
    return call('data.read', { key: 'k' + step })
  })
  await createFriday(
    options(m.provider, {
      archive,
      toolProviders: [reader([700])],
      limits: { ...limits, context: 60000 },
    }),
  ).run('go')
  const { content } = archive.messages(1, 999).at(-1)!
  expect(content).toContain('It made 60 tool calls, msg#2-61.')
  expect(content).toContain('"k60"')
  expect(content).not.toContain('"k1"')
  expect(content.length).toBeLessThan(8500)
})
test('a run cancelled before it starts leaves no trace in the archive', async () => {
  const archive = createContextArchive()
  const run = createFriday(options(model(reads(1)).provider, { archive }))
  run.cancel()
  expect((await run.run('go')).status).toBe('cancelled')
  expect(archive.messages(1, 9)).toEqual([])
})
