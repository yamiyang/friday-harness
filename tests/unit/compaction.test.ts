import { expect, test, vi } from 'vitest'
import {
  createContextArchive,
  createFriday,
  createFridaySession,
  explainFailure,
  prepareCompaction,
  type AgentOptions,
  type Ask,
  type ChatInput,
  type CompactionEvent,
  type ContextArchive,
  type ContextProvider,
  type HistoryUsage,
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
  // Each note fills its budget, so the area limit applies before the level limit.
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

type Config = {
  provider: ModelProvider
  archive: ContextArchive
  limit?: number
  room: number
  ask: Ask
  signal?: AbortSignal
  onCompaction?: (event: CompactionEvent) => void
}
const prepare = (c: Config) =>
  prepareCompaction({
    archive: c.archive,
    limit: c.limit ?? limits.context,
    allowed: () => true,
    room: c.room,
    ask: c.ask,
    signal: c.signal,
    onCompaction: c.onCompaction,
  })
const deferredAsk = () => {
  let release!: (value: string | undefined) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<string | undefined>((yes, no) => {
    release = yes
    reject = no
  })
  const ask: Ask = () => promise
  return { ask, release, reject }
}
/** Fill an archive with completed turns of the given text size. */
function seeded(archive: ContextArchive, turns: number, size: number) {
  for (let i = 0; i < turns; i++) {
    const id = archive.append({ role: 'user', content: 'u'.repeat(size) })
    archive.append({ role: 'assistant', content: 'a'.repeat(size), turn: id })
  }
  return archive
}
/** The space available for history without an archive turn. */
async function measure(prompt = 'go') {
  let usage: HistoryUsage | undefined
  const m = model(() => text('ok'))
  await createFriday(
    options(m.provider, {
      archive: createContextArchive(),
      onHistory: (u) => {
        usage = u
      },
    }),
  ).run(prompt)
  return usage!
}

test('repeated background summaries leave at least 70 percent of the usable history space free', async () => {
  const archive = createContextArchive()
  const prompt = 'p'.repeat(4500)
  const { room } = await measure(prompt)
  const m = model(() => text('ok'))
  const ratios: number[] = []
  for (let i = 0; i < 12; i++) {
    seeded(archive, 9, 160)
    expect(
      await prepareCompaction({
        archive,
        limit: limits.context,
        room,
        allowed: () => true,
        ask: async (_, __, budget) => 'n'.repeat(budget),
      }),
    ).toBe(true)
    const run = createFriday(
      options(m.provider, {
        archive,
        onHistory: (u) => ratios.push(u.size / u.room),
      }),
    )
    expect((await run.run(prompt)).output).toBe('ok')
    expect(m.inputs.at(-1)!.previous!.at(-1)!.assistant).toBe('a'.repeat(160))
    expect(archive.messages(1, 1)[0]!.content).toBe('u'.repeat(160))
  }
  expect(Math.max(...ratios)).toBeLessThanOrEqual(0.3)
  expect(m.notes).toEqual([])
})

test('repeated tool bursts leave room for at least ten more normal steps after compaction', async () => {
  const archive = createContextArchive()
  const m = model(reads(120), ({ system }) => 'n'.repeat(system!.startsWith('Merge') ? 500 : 1000))
  const usage: number[] = []
  const run = createFriday(
    options(m.provider, {
      archive,
      limits: { ...limits, context: 24000 },
      toolProviders: [reader([1000])],
      onHistory: ({ size, room }) => usage.push(size / room),
    }),
  )
  expect((await run.run('go')).output).toBe('done')
  const drops = usage.flatMap((ratio, i) => (ratio < usage[i - 1]! ? [i] : []))
  expect(drops.length).toBeGreaterThan(3)
  for (const [i, step] of drops.entries()) {
    expect(usage[step]).toBeLessThanOrEqual(0.3)
    if (i) expect(step - drops[i - 1]!).toBeGreaterThanOrEqual(10)
    expect(m.inputs[step]!.history.at(-1)!.result).toBe('k' + step + ':' + 'x'.repeat(1000))
  }
})

test('large consecutive reads do not force a summary every few calls', async () => {
  const archive = createContextArchive()
  const m = model(reads(48))
  const starts: number[] = []
  const run = createFriday(
    options(m.provider, {
      archive,
      limits: { ...limits, context: 24000 },
      toolProviders: [reader([5000])],
      onCompaction: (e) => {
        if (e.type === 'started') starts.push(m.inputs.length)
      },
    }),
  )
  expect((await run.run('go')).output).toBe('done')
  expect(starts.length).toBeLessThanOrEqual(3)
  for (const [i, input] of m.inputs.slice(1).entries()) {
    expect(input.history.at(-1)!.result).toBe(`k${i + 1}:` + 'x'.repeat(5000))
  }
  expect(m.inputs[4]!.history[0]!.result).toContain('Read msg#2 with context.recall')
  expect(archive.messages(2, 2)[0]!.content).toContain('k1:' + 'x'.repeat(5000))
})

test('a turn completed after a partial tool summary counts its answer instead of stale tool output', async () => {
  const archive = createContextArchive()
  const turn = archive.append({ role: 'user', content: 'original question' })
  archive.append({ role: 'tool', turn, content: 'first' })
  archive.commit({ level: 1, from: 1, to: 2, tools: [], sources: [], content: 'first note' })
  archive.append({ role: 'tool', turn, content: 'last' })
  archive.append({ role: 'assistant', turn, content: 'answer'.repeat(1200) })
  const ask = vi.fn<Ask>(async () => 'completed')
  expect(
    await prepareCompaction({ archive, limit: 10000, room: 9000, allowed: () => true, ask }),
  ).toBe(true)
  expect(ask.mock.calls[0]![1]).toContain('msg#4 assistant')
  expect(archive.block(2)).toMatchObject({ from: 3, to: 4 })
})

test('background preparation waits for history to pass the early watermark', async () => {
  const archive = createContextArchive()
  const m = model(() => text('ok'))
  const seen: HistoryUsage[] = []
  await createFriday(
    options(m.provider, {
      archive,
      onHistory: (usage) => seen.push({ ...usage, allowed: [...usage.allowed] }),
    }),
  ).run('short')
  expect(seen).toHaveLength(1)
  expect(seen[0]).toEqual({
    size: expect.any(Number),
    room: expect.any(Number),
    allowed: ['data.read', 'context.recall'],
  })
  const noArchive = vi.fn()
  await createFriday(options(m.provider, { onHistory: noArchive })).run('short')
  expect(noArchive).not.toHaveBeenCalled()

  const ask = vi.fn(async () => 'note')
  expect(await prepare({ archive, provider: m.provider, room: seen[0]!.room, ask })).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  expect(archive.blocks()).toEqual([])
  expect(await prepare({ archive, provider: m.provider, room: 0, ask })).toBe(false)
  const signal = AbortSignal.abort()
  expect(await prepare({ archive, provider: m.provider, room: seen[0]!.room, ask, signal })).toBe(
    false,
  )
  expect(ask).not.toHaveBeenCalled()
})

test('prepares a summary early and swaps it in without a blocking call or notice', async () => {
  const archive = createContextArchive()
  const m = model(
    (_, step) => text('answer ' + step + ' a'.repeat(300)),
    () => 'BLOCKING NOTE',
  )
  let usage: HistoryUsage | undefined
  const events: unknown[] = []
  const run = (user: string) =>
    createFriday(
      options(m.provider, {
        archive,
        onEvent: (e) => events.push({ ...e }),
        onHistory: (u) => {
          usage = u
        },
      }),
    ).run(user)
  const ask = vi.fn(async () => 'PREPARED NOTE')
  let prepared = 0
  let lastTurn = 0
  for (let i = 1; i <= 12 && !prepared; i++) {
    lastTurn = i
    expect((await run('question ' + i + ' q'.repeat(300))).status).toBe('completed')
    if (await prepare({ archive, provider: m.provider, room: usage!.room, ask })) prepared++
  }
  expect(prepared).toBe(1)
  expect(ask).toHaveBeenCalledOnce()
  expect(m.notes).toEqual([])
  expect([...archive.blocks()]).toMatchObject([{ level: 1, content: 'PREPARED NOTE' }])
  // The prepared block is used by the next request with no summary call from the turn.
  const next = await run('question 13 ' + 'q'.repeat(300))
  expect(next.status).toBe('completed')
  expect(m.notes).toEqual([])
  expect(m.inputs.at(-1)!.context).toContain('PREPARED NOTE')
  expect(m.inputs.at(-1)!.tools).toContain('context.recall')
  expect(JSON.stringify(events)).not.toContain('This conversation is long')
  for (const e of events) expect((e as { type: string }).type).not.toBe('system')
  expect(m.inputs.at(-1)!.previous!.at(-1)!.user).toContain('question ' + lastTurn + ' ')
})

test('background preparation deduplicates a running job and reports events once', async () => {
  const archive = seeded(createContextArchive(), 4, 500)
  const { ask, release } = deferredAsk()
  const events: CompactionEvent[] = []
  const first = prepare({
    archive,
    provider: undefined as never,
    room: 1000,
    ask,
    onCompaction: (e) => events.push(e),
  })
  const second = prepare({ archive, provider: undefined as never, room: 1000, ask })
  expect(second).toBe(first)
  release('ONCE')
  expect(await first).toBe(true)
  expect(await second).toBe(true)
  expect(events).toEqual([
    { type: 'started' },
    { type: 'committed', block: 1, level: 1, from: 1, to: expect.any(Number), summary: true },
  ])
  expect(archive.blocks()).toHaveLength(1)
  expect(archive.block(1)!.content).toBe('ONCE')
  // Below the limit after the block, a repeated call does nothing until new messages arrive.
  const askAgain = vi.fn(async () => 'MORE')
  expect(await prepare({ archive, provider: undefined as never, room: 1000, ask: askAgain })).toBe(
    false,
  )
  expect(askAgain).not.toHaveBeenCalled()
})

test('a failed, empty or cancelled background summary stores nothing and can be retried', async () => {
  for (const make of [
    () => async () => undefined,
    () => async () => {
      throw Error('offline')
    },
    () => {
      const controller = new AbortController()
      let calls = 0
      const ask: Ask = async () => {
        calls++
        controller.abort()
        return 'L'.repeat(100000)
      }
      return Object.assign(ask, { signal: controller.signal, calls: () => calls })
    },
  ]) {
    const archive = seeded(createContextArchive(), 4, 500)
    const ask = make()
    const { signal, calls } = ask as unknown as { signal?: AbortSignal; calls?: () => number }
    const result = await prepare({
      archive,
      provider: undefined as never,
      room: 1000,
      limit: 4000,
      ask,
      ...(signal && { signal }),
    })
    expect(result).toBe(false)
    if (calls) expect(calls()).toBe(1)
    expect(archive.blocks()).toEqual([])
  }
  // Cancellation while the model is answering also commits nothing.
  const archive = seeded(createContextArchive(), 4, 500)
  const controller = new AbortController()
  const { ask, release } = deferredAsk()
  const pending = prepare({
    archive,
    provider: undefined as never,
    room: 1000,
    ask,
    signal: controller.signal,
  })
  controller.abort()
  release('LATE')
  expect(await pending).toBe(false)
  expect(archive.blocks()).toEqual([])
  // An assistant message without a question has no turn to condense.
  const orphan = createContextArchive()
  orphan.append({ role: 'assistant', content: 'x'.repeat(1000) })
  const orphanAsk = vi.fn<Ask>(async () => 'no')
  expect(
    await prepare({ archive: orphan, provider: undefined as never, room: 1000, ask: orphanAsk }),
  ).toBe(false)
  expect(orphanAsk).not.toHaveBeenCalled()
  // Nothing to condense when the blocks alone take all the space.
  const full = createContextArchive()
  full.commit({ level: 1, from: 1, to: 1, sources: [], tools: [], content: 'x'.repeat(800) })
  const unused = vi.fn(async () => 'no')
  expect(
    await prepare({ archive: full, provider: undefined as never, room: 1000, ask: unused }),
  ).toBe(false)
  expect(unused).not.toHaveBeenCalled()
  const broken: ContextArchive = {
    ...createContextArchive(),
    messages: () => {
      throw Error('closed')
    },
  }
  expect(
    await prepare({ archive: broken, provider: undefined as never, room: 1000, ask: unused }),
  ).toBe(false)
})

test('a turn that reaches the hard limit reuses the background job it started', async () => {
  const room = (await measure()).room
  const archive = seeded(createContextArchive(), 4, Math.ceil(room / 4))
  const { ask, release } = deferredAsk()
  const job = prepare({ archive, provider: undefined as never, room, ask })
  const m = model(reads(1))
  const events: string[] = []
  setTimeout(() => release('READY NOTE'), 10)
  const state = await createFriday(
    options(m.provider, {
      archive,
      onEvent: (e) => events.push(e.type),
      onHistory: vi.fn(),
      toolProviders: [reader([900])],
    }),
  ).run('continue')
  expect(state.output).toBe('done')
  expect(await job).toBe(true)
  expect(m.notes).toEqual([])
  expect(events).not.toContain('system')
  expect(m.inputs.at(-1)!.context).toContain('READY NOTE')
  expect(m.inputs.every((input) => cost(input) <= limits.context)).toBe(true)
})

test('a turn at the hard limit falls back to a blocking summary when preparation failed', async () => {
  const room = (await measure()).room
  const archive = seeded(createContextArchive(), 4, Math.ceil(room / 4))
  const failed = vi.fn(async () => undefined)
  const job = prepare({ archive, provider: undefined as never, room, ask: failed })
  const m = model(reads(2), () => 'FALLBACK NOTE')
  const events: string[] = []
  const state = await createFriday(
    options(m.provider, {
      archive,
      onEvent: (e) => events.push(e.type),
      toolProviders: [reader([900])],
    }),
  ).run('continue')
  expect(state.output).toBe('done')
  expect(await job).toBe(false)
  expect(failed).toHaveBeenCalledOnce()
  expect(m.notes.length).toBeGreaterThan(0)
  expect(events).toContain('system')
  expect(m.inputs.at(-1)!.context).toContain('FALLBACK NOTE')
})

test('background preparation covers older tool messages of a turn in progress', async () => {
  const archive = createContextArchive()
  const user = archive.append({ role: 'user', content: 'u'.repeat(400) })
  for (let i = 0; i < 2; i++)
    archive.append({ role: 'tool', tool: 'data.read', content: 't'.repeat(400), turn: user })
  const events: CompactionEvent[] = []
  const ask = vi.fn<Ask>(async () => 'MID NOTE')
  expect(
    await prepareCompaction({
      archive,
      limit: 4000,
      allowed: (tool) => tool === 'data.read',
      room: 1000,
      ask,
      onCompaction: (e) => events.push(e),
    }),
  ).toBe(true)
  expect(archive.block(1)).toMatchObject({
    level: 1,
    from: 1,
    to: 2,
    tools: ['data.read'],
    content: 'MID NOTE',
  })
  expect(ask.mock.calls[0]![1]).toContain('msg#2 tool')
  expect(events.map((e) => e.type)).toEqual(['started', 'committed'])
  // The newest tool result stays verbatim for the running turn.
  const again = vi.fn(async () => 'MORE')
  expect(
    await prepareCompaction({
      archive,
      limit: 4000,
      allowed: (tool) => tool === 'data.read',
      room: 1000,
      ask: again,
    }),
  ).toBe(false)
  expect(again).not.toHaveBeenCalled()
})

test('a wrapped archive shares its background preparation with a turn at the hard limit', async () => {
  const raw = createContextArchive() as ContextArchive & { shared?: object }
  raw.shared = raw
  const room = (await measure()).room
  seeded(raw, 4, Math.ceil(room / 4))
  const { ask, release } = deferredAsk()
  const events: CompactionEvent[] = []
  const job = prepareCompaction({
    archive: raw,
    limit: limits.context,
    allowed: () => true,
    room,
    ask,
    onCompaction: (e) => events.push(e),
  })
  const wrapper = { ...raw }
  expect(wrapper.shared).toBe(raw)
  const m = model(reads(1), () => 'FALLBACK NOTE')
  setTimeout(() => release('READY NOTE'), 10)
  const state = await createFriday(
    options(m.provider, { archive: wrapper, toolProviders: [reader([900])] }),
  ).run('continue')
  expect(state.output).toBe('done')
  expect(await job).toBe(true)
  expect(m.notes).toEqual([])
  expect(events.filter((e) => e.type === 'committed')).toHaveLength(1)
  expect(raw.blocks()).toHaveLength(1)
  expect(raw.blocks()[0]!.content).toBe('READY NOTE')
})

test('preparation discards its summary if another block covered the range while the model wrote', async () => {
  const archive = seeded(createContextArchive(), 4, 500)
  const events: CompactionEvent[] = []
  const ask: Ask = async () => {
    archive.commit({ level: 1, from: 1, to: 2000, sources: [], tools: [], content: 'OTHER' })
    return 'NOTE'
  }
  expect(
    await prepareCompaction({
      archive,
      limit: 4000,
      allowed: () => true,
      room: 1000,
      ask,
      onCompaction: (e) => events.push(e),
    }),
  ).toBe(false)
  expect(events).toEqual([{ type: 'started' }])
  expect(archive.blocks()).toHaveLength(1)
  expect(archive.blocks()[0]!.content).toBe('OTHER')
})

test('a failed archive commit stores nothing and reports no committed event', async () => {
  const raw = seeded(createContextArchive(), 4, 500)
  const archive: ContextArchive = {
    ...raw,
    commit() {
      throw Error('STALE_COMPACTION')
    },
  }
  const events: CompactionEvent[] = []
  expect(
    await prepareCompaction({
      archive,
      limit: 4000,
      allowed: () => true,
      room: 1000,
      ask: async () => 'NOTE',
      onCompaction: (e) => events.push(e),
    }),
  ).toBe(false)
  expect(events).toEqual([{ type: 'started' }])
  expect(raw.blocks()).toEqual([])
})

test('a merge yields when another writer retired its sources while the model wrote', async () => {
  const archive = createContextArchive()
  for (let i = 0; i < 4; i++) {
    const id = archive.append({ role: 'user', content: 'q '.repeat(200) })
    archive.append({ role: 'assistant', turn: id, content: 'a '.repeat(200) })
  }
  for (let i = 0; i < 4; i++)
    archive.commit({
      level: 1,
      from: i * 2 + 1,
      to: i * 2 + 2,
      sources: [],
      tools: [],
      content: 'n '.repeat(150),
    })
  const id = archive.append({ role: 'user', content: 'new '.repeat(200) })
  archive.append({ role: 'assistant', turn: id, content: 'ans '.repeat(200) })
  const ask = vi.fn<Ask>(async (system) => {
    if (system.startsWith('Merge')) {
      archive.commit({ level: 2, from: 1, to: 4, sources: [1, 2], tools: [], content: 'RACE' })
      return 'MERGED'
    }
    return 'NEW NOTE'
  })
  expect(
    await prepareCompaction({
      archive,
      limit: 4000,
      allowed: () => true,
      room: 1000,
      ask,
    }),
  ).toBe(true)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(archive.blocks().some((b) => b.content === 'MERGED')).toBe(false)
  expect(archive.blocks().some((b) => b.content === 'RACE')).toBe(true)
})

test('a blocking summary yields when another writer covered its range while the model wrote', async () => {
  const archive = seeded(createContextArchive(), 4, 3000)
  const m = model(reads(1), () => {
    archive.commit({ level: 1, from: 1, to: 9999, sources: [], tools: [], content: 'RACE' })
    return 'NOTE'
  })
  const state = await createFriday(
    options(m.provider, { archive, toolProviders: [reader([900])] }),
  ).run('continue')
  expect(state.output).toBe('done')
  expect(m.notes).toHaveLength(1)
  expect(archive.blocks().map((b) => b.content)).toEqual(['RACE'])
})

test('archived turns keep images without charging their base64 data to the context budget', async () => {
  const image = { mime: 'image/png' as const, data: 'iVBORw0KGgo=' }
  const archive = createContextArchive()
  const m = model(() => text('fine'))
  await createFriday(options(m.provider, { archive, images: [image] })).run('first')
  expect(archive.messages(1, 1)[0]!.images).toEqual([image])
  await createFriday(options(m.provider, { archive })).run('second')
  expect(m.inputs[1]!.previous).toEqual([{ user: 'first', assistant: 'fine', images: [image] }])
  const big = { mime: 'image/png' as const, data: 'A'.repeat(100000) }
  const other = createContextArchive()
  const t = other.append({ role: 'user', content: 'q', images: [big] })
  other.append({ role: 'assistant', turn: t, content: 'a' })
  const ask = vi.fn<Ask>(async () => 'note')
  expect(
    await prepareCompaction({ archive: other, limit: 10000, room: 3000, allowed: () => true, ask }),
  ).toBe(false)
  expect(ask).not.toHaveBeenCalled()
  const m2 = model(() => text('ok'))
  await createFriday(
    options(m2.provider, {
      archive: createContextArchive(),
      images: [image],
      contextProviders: [directory],
    }),
  ).run('go')
  expect(m2.inputs[0]!.images).toEqual([image])
})
