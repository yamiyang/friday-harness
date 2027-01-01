import { test, expect, onTestFinished, vi } from 'vitest'
import { runCLI, type ConsoleIO } from '@friday/cli'
const provider = {
  type: 'openai-compatible',
  baseURL: 'https://test.example/gw/v1',
  apiKeyEnv: 'CUSTOM_KEY',
  model: 'configured',
  stream: false,
}
const hands = { type: 'mock' }
const settings = JSON.stringify({ provider, hands })
const env = {
  FRIDAY_BASE_URL: 'https://test.example/v1',
  FRIDAY_API_KEY: 'test-token',
  FRIDAY_MODEL: 'sample',
  CUSTOM_KEY: 'custom-token',
}
function text(content = 'hello') {
  return { message: { content }, finish_reason: 'stop' }
}
function setup(argv: string[], config: string | undefined = undefined, ...answers: object[]) {
  const wire = vi.fn<typeof fetch>(async () =>
    Response.json({
      choices: [answers.shift() ?? text()],
      usage: { completion_tokens: 2, prompt_tokens: 9 },
    }),
  )
  const io: ConsoleIO = {
    env: { ...env },
    interactive: false,
    now: () => 0,
    readConfig: vi.fn(() => config),
    saveConfig: vi.fn(),
    write: vi.fn(),
    error: vi.fn(),
    ask: vi.fn(),
    openBody: vi.fn(async () => ({ body: new MockBody({ VERSION: '1.0.1' }), close: vi.fn() })),
    transport: wire,
  }
  const output = () =>
    vi
      .mocked(io.write)
      .mock.calls.map((c) => c[0])
      .join('')
  const errors = () =>
    vi
      .mocked(io.error)
      .mock.calls.map((c) => c[0])
      .join('')
  return {
    io,
    wire,
    output,
    errors,
    run: () => runCLI(argv, io),
    body: (n = 0) => JSON.parse(String(wire.mock.calls[n]![1]!.body)),
  }
}
test.each([[], ['help'], ['--help'], ['-h']])('offline help %#', async (...args) => {
  const t = setup(args)
  expect(await t.run()).toBe(0)
  expect(t.output()).toMatch(/friday run/)
  expect(t.io.readConfig).not.toHaveBeenCalled()
  expect(t.wire).not.toHaveBeenCalled()
})
test.each([
  ['bogus'],
  ['run'],
  ['run', ' '],
  ['run', 'a', 'b'],
  ['run', '--api-key', 'private'],
  ['run', 'x', '--model'],
  ['doctor', 'prompt'],
  ['init', '--model', 'm'],
  ['init', '--json'],
  ['chat', '--json'],
  ['run', 'x', '--verbose', '--json'],
])('usage errors redact arguments %#', async (...args) => {
  const t = setup(args)
  expect(await t.run()).toBe(2)
  if (args.includes('--json')) {
    expect(t.errors()).toBe('')
    expect(JSON.parse(t.output())).toEqual({ status: 'failed', output: 'USAGE' })
  } else expect(t.errors()).toContain('USAGE')
  expect(t.errors() + t.output()).not.toContain('private')
  expect(t.wire).not.toHaveBeenCalled()
})
test('init writes a local template with a variable name and no secret', async () => {
  const t = setup(['init'])
  expect(await t.run()).toBe(0)
  const value = vi.mocked(t.io.saveConfig).mock.calls[0]![0]
  expect(value).not.toContain('test-token')
  expect(JSON.parse(value)).toEqual({
    provider: {
      ...provider,
      baseURL: env.FRIDAY_BASE_URL,
      model: 'sample',
      apiKeyEnv: 'FRIDAY_API_KEY',
      stream: true,
    },
    body: { type: 'local' },
  })
  expect(t.output()).toContain('FRIDAY_API_KEY')
  expect(t.wire).not.toHaveBeenCalled()
})
test('init works offline with no environment and uses safe placeholders', async () => {
  const t = setup(['init'])
  t.io.env = {}
  expect(await t.run()).toBe(0)
  expect(vi.mocked(t.io.saveConfig).mock.calls[0]![0]).toContain('gateway.example')
})
test('init never overwrites an existing file or saves a credential-bearing URL', async () => {
  const existing = setup(['init'], settings)
  expect(await existing.run()).toBe(2)
  expect(existing.errors()).toContain('CONFIG_EXISTS')
  expect(existing.io.saveConfig).not.toHaveBeenCalled()
  const bad = setup(['init'])
  bad.io.env.FRIDAY_BASE_URL = 'https://secret@bad.example'
  expect(await bad.run()).toBe(2)
  expect(bad.io.saveConfig).not.toHaveBeenCalled()
})
test.each([
  '{',
  'null',
  '{}',
  JSON.stringify({ provider, hands: { type: 'docker' } }),
  JSON.stringify({ provider: { ...provider, type: 'other' }, hands }),
  JSON.stringify({ provider: { ...provider, apiKey: 'private' }, hands }),
  JSON.stringify({ provider: { ...provider, apiKeyEnv: 'bad key' }, hands }),
  JSON.stringify({ provider: { ...provider, stream: 'false' }, hands }),
  JSON.stringify({ provider: { ...provider, baseURL: 'http://untrusted.test' }, hands }),
])('invalid profiles cannot fall back to process secrets %#', async (config) => {
  const t = setup(['run', 'go'], config)
  expect(await t.run()).toBe(2)
  expect(t.wire).not.toHaveBeenCalled()
  expect(t.errors()).toContain('INVALID_CONFIG')
  expect(t.errors()).not.toContain('private')
})
test('missing credentials fail locally, never use a different key', async () => {
  const t = setup(['doctor'], settings)
  delete t.io.env.CUSTOM_KEY
  expect(await t.run()).toBe(2)
  expect(t.errors()).toContain('CUSTOM_KEY')
  expect(t.wire).not.toHaveBeenCalled()
})
test('read and write errors are safe', async () => {
  for (const operation of ['readConfig', 'saveConfig'] as const) {
    const t = setup(['init'])
    t.io[operation] = () => {
      throw Error('sensitive path')
    }
    expect(await t.run()).toBe(2)
    expect(t.errors()).toContain('CONFIG_IO')
    expect(t.errors()).not.toContain('sensitive')
  }
})
test('doctor performs just one tool-free model probe with configured credentials', async () => {
  const t = setup(['doctor'], settings)
  expect(await t.run()).toBe(0)
  expect(t.output()).toContain('configured')
  expect(t.output()).not.toContain('custom-token')
  expect(t.wire).toHaveBeenCalledOnce()
  expect(t.wire.mock.calls[0]![0]).toBe(provider.baseURL + '/chat/completions')
  expect(t.wire.mock.calls[0]![1]!.headers).toMatchObject({ Authorization: 'Bearer custom-token' })
  expect(t.body()).not.toHaveProperty('tools')
  expect(t.body().messages).toEqual([{ role: 'user', content: 'Reply with OK.' }])
  expect(t.body().max_completion_tokens).toBeLessThanOrEqual(64)
})
test('doctor reports authentication failure in machine-readable form', async () => {
  const t = setup(['doctor', '--json'])
  t.wire.mockResolvedValueOnce(new Response('private', { status: 401 }))
  expect(await t.run()).toBe(1)
  expect(JSON.parse(t.output())).toMatchObject({ status: 'failed', output: 'http_401' })
  expect(t.output() + t.errors()).not.toContain('private')
})
function tool(name = 'fs_write', args: object = { path: 'package.json', content: 'v' }) {
  return {
    message: {
      tool_calls: [
        { type: 'function', id: 'tool-x', function: { name, arguments: JSON.stringify(args) } },
      ],
    },
    finish_reason: 'tool_calls',
  }
}
test('run emits just text and applies the model override without mutating config', async () => {
  const t = setup(['run', '--model', 'new', 'hello'], settings)
  expect(await t.run()).toBe(0)
  expect(t.output()).toBe('hello\n')
  expect(t.errors()).toBe('')
  expect(t.body()).toMatchObject({
    model: 'new',
    stream: false,
    messages: [
      { role: 'system', content: expect.stringContaining('LocalBody') },
      { role: 'user', content: 'hello' },
    ],
  })
  expect(t.body().tools.map((x: { function: { name: string } }) => x.function.name)).toEqual([
    'fs_write',
    'fs_read',
  ])
  expect(t.io.saveConfig).not.toHaveBeenCalled()
})
test('env-only run streams safely and reports usage and tool name on stderr', async () => {
  const t = setup(
    ['run', 'read', '--verbose'],
    undefined,
    tool('fs_read', { path: 'VERSION' }),
    text('ok\u001b[2J\r!'),
  )
  expect(await t.run()).toBe(0)
  expect(t.body().stream).toBe(true)
  expect(t.body(1).messages.at(-1)).toMatchObject({ role: 'tool', content: '1.0.1' })
  expect(t.errors()).toContain('fs.read')
  expect(t.errors()).toMatch(/2 steps.*4 output tokens/)
  expect(t.output()).toBe('ok[2J!\n')
})
test('JSON is one clean record even with a TTY and refuses sensitive writes', async () => {
  const t = setup(['run', 'write', '--json'], settings, tool())
  t.io.interactive = true
  expect(await t.run()).toBe(1)
  expect(JSON.parse(t.output())).toMatchObject({
    status: 'failed',
    output: 'denied',
    steps: 1,
    model: 'configured',
    used: 2,
  })
  expect(t.io.ask).not.toHaveBeenCalled()
  expect(t.errors()).toBe('')
})
test('successful JSON output preserves model text and the legacy token option', async () => {
  const t = setup(
    ['run', 'hi', '--json'],
    JSON.stringify({ provider: { ...provider, tokenParameter: 'max_tokens' }, hands }),
    text('你好'),
  )
  expect(await t.run()).toBe(0)
  expect(t.body().max_tokens).toBe(2048)
  expect(JSON.parse(t.output())).toMatchObject({ output: '你好', status: 'completed' })
})
test('piped input cannot grant a sensitive write', async () => {
  const t = setup(['run', 'write'], settings, tool())
  expect(await t.run()).toBe(1)
  expect(t.errors()).toContain('denied')
  expect(t.io.ask).not.toHaveBeenCalled()
})
test.each([
  ['yes', 0],
  ['Y', 0],
  ['', 1],
  ['no', 1],
  [undefined, 1],
] as const)('review exact arguments %s', async (answer, code) => {
  const t = setup(['run', 'write'], settings, tool())
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce(answer)
  expect(await t.run()).toBe(code)
  expect(t.io.ask).toHaveBeenCalledWith(
    expect.stringMatching(/fs.write.*"path":"package.json".*"content":"v".*y\/N/),
    expect.any(AbortSignal),
  )
  expect(t.wire).toHaveBeenCalledTimes(code === 0 ? 2 : 1)
})
test('chat keeps context, accepts explicit writes, and handles blank and exit commands', async () => {
  const t = setup(['chat'], settings, text('first'), tool(), text('done'))
  t.io.interactive = true
  const lines = [' ', 'hi', 'write', 'y', '/exit']
  t.io.ask = async () => lines.shift()
  expect(await t.run()).toBe(0)
  expect(t.body(1).messages[2]).toEqual({ role: 'assistant', content: 'first' })
  expect(t.body(2).messages.at(-1).content).toBe('written:1')
  expect(t.output()).toContain('Friday Harness')
  expect(t.output()).toContain('done')
  expect(t.errors()).toMatch(/output tokens/)
  expect(lines).toHaveLength(0)
})
test('chat handles EOF after a rejected action', async () => {
  const t = setup(['chat'], settings, tool())
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce('write')
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('denied')
})
test('chat needs a terminal', async () => {
  const t = setup(['chat'])
  expect(await t.run()).toBe(2)
  expect(t.errors()).toContain('TTY')
  expect(t.wire).not.toHaveBeenCalled()
})
test('an incomplete env-only profile blocks the request', async () => {
  const t = setup(['run', 'go'])
  delete t.io.env.FRIDAY_MODEL
  expect(await t.run()).toBe(2)
  expect(t.wire).not.toHaveBeenCalled()
})
test('an env-only invocation can supply its model on the command line', async () => {
  const t = setup(['run', 'hello', '--model', 'override'])
  delete t.io.env.FRIDAY_MODEL
  expect(await t.run()).toBe(0)
  expect(t.body().model).toBe('override')
})
test('guide new users to init without sending data to placeholder destinations', async () => {
  const t = setup(['run', 'hello'])
  t.io.env = {}
  expect(await t.run()).toBe(2)
  expect(t.errors()).toContain('friday init')
  const unset = setup(
    ['doctor'],
    JSON.stringify({ provider: { ...provider, baseURL: 'https://gateway.example/v1' }, hands }),
  )
  expect(await unset.run()).toBe(2)
  expect(unset.errors()).toContain('config.json')
  expect(unset.wire).not.toHaveBeenCalled()
})
test('approval renders invisible direction and terminal controls as visible escapes', async () => {
  const t = setup(
    ['run', 'write'],
    settings,
    tool('fs_write', { path: 'a\u202eb', content: '\u009b2J' }),
  )
  t.io.interactive = true
  await t.run()
  expect(t.io.ask).toHaveBeenCalledWith(
    expect.stringContaining('a\\u202eb'),
    expect.any(AbortSignal),
  )
  expect(t.io.ask).toHaveBeenCalledWith(
    expect.stringContaining('\\u009b2J'),
    expect.any(AbortSignal),
  )
})
test('JSON output reports configuration failures as a single object', async () => {
  const t = setup(['run', 'hello', '--json'], settings)
  delete t.io.env.CUSTOM_KEY
  expect(await t.run()).toBe(2)
  expect(t.errors()).toBe('')
  expect(JSON.parse(t.output())).toMatchObject({ status: 'failed', output: 'MISSING_API_KEY' })
})
test('broken JSON profiles produce JSON diagnostics', async () => {
  const t = setup(['doctor', '--json'], '{')
  expect(await t.run()).toBe(2)
  expect(JSON.parse(t.output())).toMatchObject({ status: 'failed', output: 'INVALID_CONFIG' })
})
test('the diagnostic summary reports measured duration and singular steps', async () => {
  const t = setup(['run', 'hello', '--verbose'])
  t.io.now = vi.fn().mockReturnValueOnce(50).mockReturnValueOnce(123.6)
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('1 step · 2 output tokens · 74 ms')
})
test('a read trace identifies the virtual path without injecting a terminal control', async () => {
  const t = setup(
    ['run', 'read', '--verbose'],
    settings,
    tool('fs_read', { path: 'VERSION\u001b' }),
    text(),
  )
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('fs.read("VERSION\\u001b")')
  expect(t.errors()).not.toContain('\u001b')
})
test('EOF while reviewing a write closes chat after rejecting the action', async () => {
  const t = setup(['chat'], settings, tool())
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce('write')
  expect(await t.run()).toBe(0)
  expect(t.io.ask).toHaveBeenCalledTimes(2)
  expect(t.errors()).toContain('denied')
})
test('Friday Harness help uses one command for both package names', async () => {
  const t = setup(['--help'])
  expect(await t.run()).toBe(0)
  expect(t.output()).toContain('Friday Harness')
  for (const command of ['init', 'doctor', 'run', 'chat'])
    expect(t.output()).toContain('friday ' + command)
  expect(t.output()).toContain('@kinyo/harness')
  expect(t.output()).toContain('friday-harness')
})

test('the new profile and the previous profile select the local project', async () => {
  for (const profile of [
    { provider, body: { type: 'local' } },
    { provider, body: { type: 'mock' } },
    { provider, hands: { type: 'mock' } },
  ]) {
    const t = setup(['run', 'check'], JSON.stringify(profile), tool('fs_read', { path: 'VERSION' }))
    expect(await t.run()).toBe(0)
    expect(t.io.openBody).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'local', exec: true }),
    )
    expect(t.body(1).messages.at(-1).content).toBe('1.0.1')
  }
  const t = setup(['--help'])
  await t.run()
  expect(t.output()).toContain('LocalBody')
  expect(t.output()).not.toContain('Hands')
})
test.each([
  { body: { type: 'mock' }, hands },
  { body: { type: 'remote' } },
  { body: { type: 'mock', url: 'file' } },
])('CLI rejects ambiguous or unimplemented Body options %#', async (extra) => {
  const t = setup(['run', 'hi'], JSON.stringify({ provider, ...extra }))
  expect(await t.run()).toBe(2)
  expect(t.wire).not.toHaveBeenCalled()
})

function remote(t: ReturnType<typeof setup>, result = 'exit=0') {
  const id = 'docker@1:' + crypto.randomUUID()
  t.io.env.FRIDAY_BODY_SCOPE = JSON.stringify({
    tenant: 'acme',
    workspace: 'w',
    session: 's',
    principal: 'p',
  })
  t.io.env.FRIDAY_BODY_URL = 'http://127.0.0.1:8787'
  t.io.env.FRIDAY_BODY_TOKEN = 'z'.repeat(40)
  const calls: Record<string, unknown>[] = []
  t.io.bodyTransport = async (url, init) => {
    expect(url).toBe('http://127.0.0.1:8787/v1/body')
    const msg = JSON.parse(String(init!.body))
    calls.push(msg)
    return Response.json(
      msg.method === 'connect'
        ? { id, tools: ['fs.read', 'fs.write', 'sandbox.exec'] }
        : { executionId: msg.data.executionId, status: 'completed', result },
    )
  }
  return calls
}
test('remote shell requires exact approval and receives no model credentials or private prompt', async () => {
  const t = setup(
    ['chat', '--remote'],
    settings,
    tool('sandbox_exec', { command: 'npm test' }),
    text('ok'),
  )
  const calls = remote(t)
  t.io.interactive = true
  vi.mocked(t.io.ask)
    .mockResolvedValueOnce('private prompt')
    .mockResolvedValueOnce('y')
    .mockResolvedValueOnce('/exit')
  expect(await t.run()).toBe(0)
  expect(t.output()).toContain('Remote Docker')
  expect(t.output()).not.toContain('Mock Body')
  expect(t.body().messages[0].content).toContain('/workspace')
  expect(JSON.stringify(t.body())).not.toContain('virtual tool')
  expect(t.body(1).messages.at(-1).content).toBe('exit=0')
  expect(vi.mocked(t.io.ask).mock.calls[1]![0]).toContain(
    'Approve remote sandbox.exec {"command":"npm test"}',
  )
  expect(calls.filter((c) => c.method === 'execute')).toHaveLength(1)
  expect(JSON.stringify(calls)).not.toMatch(/custom-token|private prompt/)
  expect(JSON.stringify(t.wire.mock.calls)).not.toContain(t.io.env.FRIDAY_BODY_TOKEN)
})
test('remote noninteractive sensitive writes are denied, reads execute', async () => {
  const denied = setup(['run', '--remote', 'write', '--json'], settings, tool())
  const calls = remote(denied)
  expect(await denied.run()).toBe(1)
  expect(calls.every((c) => c.method === 'connect')).toBe(true)
  const read = setup(['run', '--remote', 'read'], settings, tool('fs_read', { path: 'a' }))
  remote(read)
  expect(await read.run()).toBe(0)
  expect(read.body(1).messages.at(-1).content).toBe('exit=0')
})
test('credentials are separated and remote configuration failures never fall back', async () => {
  const t = setup(['run', '--remote', 'hi'], settings)
  expect(await t.run()).toBe(2)
  expect(t.errors()).toContain('BODY_UNAVAILABLE')
  const calls = remote(t)
  t.io.env.CUSTOM_KEY = t.io.env.FRIDAY_BODY_TOKEN
  expect(await t.run()).toBe(2)
  expect(calls).toEqual([])
  expect(t.wire).not.toHaveBeenCalled()
})
test.each([
  ['doctor', '--remote'],
  ['worker', '--json'],
  ['init', '--remote'],
])('reject incoherent command %#', async (...argv) => {
  const t = setup(argv)
  expect(await t.run()).toBe(2)
  expect(t.wire).not.toHaveBeenCalled()
})
test('chat never redispatches a write stopped midway and settles it through /reconcile', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const t = setup(['chat', '--remote'], settings, tool(), text('next turn'))
  const calls = remote(t)
  const base = t.io.bodyTransport!
  let key = ''
  let inspections = 0
  t.io.bodyTransport = async (url, opts) => {
    const rpc = JSON.parse(String(opts!.body))
    if (rpc.method === 'inspect') {
      expect(rpc.data).toBe(key)
      return Response.json({
        executionId: key,
        status: inspections++ ? 'completed' : 'running',
        result: 'written',
      })
    }
    const reply = await base(url, opts)
    if (rpc.method === 'execute') {
      key = rpc.data.executionId
      // The turn reaches its limit while the write is running.
      await vi.advanceTimersByTimeAsync(999 * 60000)
      throw Error('lost')
    }
    return reply
  }
  t.io.interactive = true
  const answers = ['write', 'yes', 'write again', '/reconcile', '/reconcile', 'go on', '/exit']
  vi.mocked(t.io.ask).mockImplementation(async () => answers.shift())
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('/reconcile')
  expect(inspections).toBe(2)
  expect(t.output()).toContain('next turn')
  expect(calls.filter((c) => c.method === 'execute')).toHaveLength(1)
  expect(t.wire).toHaveBeenCalledTimes(2)
})
test('option terminator protects prompts that look like switches', async () => {
  const t = setup(['run', '--', '--json'], settings)
  expect(await t.run()).toBe(0)
  expect(t.body().messages.at(-1).content).toBe('--json')
  expect(t.output()).toBe('hello\n')
})
test('a named target is honored and explicit local overrides it for just one turn', async () => {
  const t = setup(['run', 'hi'], settings)
  const stored = JSON.stringify({ version: 1, selected: 'docker', entries: [] })
  t.io.readBodies = () => stored
  const close = vi.fn()
  t.io.openBody = vi.fn(async () => ({ body: new MockBody(), close }))
  expect(await t.run()).toBe(0)
  expect(t.io.openBody).toHaveBeenCalledWith(expect.objectContaining({ type: 'docker' }))
  expect(close).toHaveBeenCalledOnce()
  expect(await runCLI(['run', 'hi', '--body', 'mock'], t.io)).toBe(2)
  expect(t.io.openBody).toHaveBeenCalledOnce()
  for (const flags of [['--local'], ['--body', 'local']]) {
    expect(await runCLI(['run', 'hi', ...flags], t.io)).toBe(0)
    expect(t.io.openBody).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'local' }))
  }
  expect(await runCLI(['run', 'hi', '--body', 'absent'], t.io)).toBe(2)
  expect(t.errors()).toContain('BODY_NOT_FOUND')
})
import { MockBody } from '@friday/testkit'
test.each([['--docker'], ['--ssh', 'dev@linux'], ['--body', 'build']])(
  'temporary selection %# cleans up on provider failure',
  async (...args) => {
    const t = setup(['run', 'hi', ...args], settings)
    t.io.readBodies = () =>
      JSON.stringify({
        version: 1,
        selected: 'mock',
        entries: [{ name: 'build', type: 'ssh', target: 'box' }],
      })
    const close = vi.fn()
    t.io.openBody = vi.fn(async () => ({ body: new MockBody(), close }))
    t.wire.mockRejectedValue(Error('offline'))
    expect(await t.run()).toBe(1)
    expect(t.wire).toHaveBeenCalledTimes(3)
    expect(t.io.openBody).toHaveBeenCalledWith(
      expect.objectContaining({ type: args[0] === '--docker' ? 'docker' : 'ssh' }),
    )
    expect(close).toHaveBeenCalledOnce()
  },
)
test('bad direct SSH input cannot reach an opener or model', async () => {
  const t = setup(['run', 'x', '--ssh', 'bad host'], settings)
  t.io.openBody = vi.fn()
  expect(await t.run()).toBe(2)
  expect(t.io.openBody).not.toHaveBeenCalled()
  expect(t.wire).not.toHaveBeenCalled()
})
test('managed chat identifies the actual destination and cleans up on EOF', async () => {
  const t = setup(['chat', '--ssh', 'dest'], settings, tool())
  t.io.interactive = true
  const close = vi.fn()
  t.io.openBody = async () => ({ body: new MockBody(), close })
  vi.mocked(t.io.ask).mockResolvedValueOnce('write')
  expect(await t.run()).toBe(0)
  expect(t.output()).toContain('SSH dest')
  expect(vi.mocked(t.io.ask).mock.calls[1]![0]).toContain('SSH dest')
  expect(close).toHaveBeenCalledOnce()
})
test('SSH host and username stay out of the model request', async () => {
  const t = setup(['run', '--ssh', 'private-user@internal-build', 'read'], settings)
  t.io.openBody = async () => ({ body: new MockBody(), close: vi.fn() })
  expect(await t.run()).toBe(0)
  expect(JSON.stringify(t.body())).not.toMatch(/private-user|internal-build/)
})
test('a cleanup failure returns exactly one JSON failure', async () => {
  const t = setup(['run', '--json', '--docker', 'go'], settings)
  t.io.openBody = async () => ({
    body: new MockBody(),
    close: async () => {
      throw Error('private')
    },
  })
  expect(await t.run()).toBe(2)
  expect(JSON.parse(t.output())).toEqual({ status: 'failed', output: 'CLEANUP_FAILED' })
  expect(t.errors()).toBe('')
})

test('local commands have a separate opt-out and display host approval', async () => {
  for (const opt of [false, true]) {
    const t = setup(['run', 'go'], settings, tool())
    t.io.interactive = true
    t.io.env.FRIDAY_BODY_EXEC = '1'
    if (!opt) t.io.env.FRIDAY_LOCAL_EXEC = '0'
    expect(await t.run()).toBe(1)
    expect(t.io.openBody).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'local', exec: opt }),
    )
    expect(t.io.ask).toHaveBeenCalledWith(
      expect.stringContaining('Approve LocalBody'),
      expect.any(AbortSignal),
    )
  }
})
test.each([true, false])(
  'sandbox.exec on the host requires host authorization even with a capable adapter (%s)',
  async (enabled) => {
    const command = 'printf hi'
    const t = setup(['run', 'hello'], settings, tool('sandbox_exec', { command }))
    t.io.interactive = true
    if (!enabled) t.io.env.FRIDAY_LOCAL_EXEC = '0'
    t.io.env.FRIDAY_BODY_EXEC = '1'
    const execute = vi.fn()
    t.io.openBody = async () => ({
      body: {
        id: 'local@1:fixture',
        capabilities: async () => ['sandbox.exec'],
        execute,
        cancel: vi.fn(),
        inspect: vi.fn(),
      },
      close: vi.fn(),
    })
    expect(await t.run()).toBe(enabled ? 1 : 0)
    const names = (t.body().tools ?? []).map((t: { function: { name: string } }) => t.function.name)
    expect(names).toEqual(enabled ? ['sandbox_exec'] : [])
    if (enabled)
      expect(t.io.ask).toHaveBeenCalledWith(
        expect.stringMatching(/LocalBody.*unsandboxed.*printf hi/),
        expect.any(AbortSignal),
      )
    else {
      expect(t.io.ask).not.toHaveBeenCalled()
      expect(JSON.parse(String(t.body(1).messages.at(-1).content)).error.code).toBe('UNKNOWN_TOOL')
    }
    expect(execute).not.toHaveBeenCalled()
  },
)

test.each(['src/main.ts', 'docs/说明.md', 'notes with spaces.txt', 'VERSION'])(
  'ordinary project edits and reads need no prompt for %s',
  async (path) => {
    const t = setup(
      ['run', 'edit'],
      settings,
      tool('fs_write', { path, content: 'hello' }),
      tool('fs_read', { path }),
    )
    t.io.interactive = true
    expect(await t.run()).toBe(0)
    expect(t.body(2).messages.at(-1).content).toBe('hello')
    expect(t.io.ask).not.toHaveBeenCalled()
  },
)
test('automation can edit ordinary files without interactive input', async () => {
  const t = setup(
    ['run', 'edit', '--json'],
    settings,
    tool('fs_write', { path: 'doc.txt', content: 'ok' }),
  )
  expect(await t.run()).toBe(0)
  expect(JSON.parse(t.output()).status).toBe('completed')
  expect(t.io.ask).not.toHaveBeenCalled()
})
test.each([
  'package.json',
  'nested/Package.JSON',
  'tools/run.sh',
  'Makefile',
  'app.config.ts',
  'Dockerfile',
  'Cargo.toml',
  'bin/runner',
  '.github/workflows/deploy.yml',
  'scripts/build',
  'pnpm-lock.yaml',
  'node_modules/a/index.js',
])('sensitive writes need review for %s', async (path) => {
  const t = setup(['run', 'edit'], settings, tool('fs_write', { path, content: 'v' }))
  t.io.interactive = true
  expect(await t.run()).toBe(1)
  expect(t.io.ask).toHaveBeenCalledWith(expect.stringContaining(path), expect.any(AbortSignal))
})
test.each([
  '.env',
  'keys/id_rsa',
  'private/credentials.json',
  'secrets/token.txt',
  'signing.PEM',
  'auth/secret.yaml',
])('sensitive reads need review for %s', async (path) => {
  const t = setup(['run', 'read'], settings, tool('fs_read', { path }))
  t.io.interactive = true
  expect(await t.run()).toBe(1)
  expect(t.io.ask).toHaveBeenCalledWith(expect.stringContaining(path), expect.any(AbortSignal))
  expect(t.wire).toHaveBeenCalledTimes(1)
})
test.each(['', ' \n', '#!/bin/sh\nexit 0'])(
  'destructive or executable writes need approval %#',
  async (content) => {
    const t = setup(['run', 'edit'], settings, tool('fs_write', { path: 'note', content }))
    expect(await t.run()).toBe(1)
    expect(t.errors()).toContain('denied')
  },
)
test('manifest reads are ordinary, even when editing them requires review', async () => {
  const t = setup(['run', 'read'], settings, tool('fs_read', { path: 'package.json' }))
  expect(await t.run()).toBe(0)
})

test('the terminal is offered by default with shell instructions, and inspects without approval', async () => {
  const t = setup(['run', 'check'], settings, tool('sandbox_exec', { command: 'pwd' }))
  t.io.interactive = true
  const commands: string[] = []
  t.io.openBody = async ({ exec }) => ({
    body: {
      id: 'local@1:fixture',
      capabilities: async () => (exec ? ['sandbox.exec'] : []),
      async *execute({ action, executionId }) {
        commands.push(action.args.command!)
        yield { type: 'completed', executionId, result: 'project\nexit=0' }
      },
      inspect: vi.fn(),
      cancel: vi.fn(),
    },
    close: vi.fn(),
  })
  expect(await t.run()).toBe(0)
  expect(t.body().tools[0].function).toMatchObject({
    name: 'sandbox_exec',
    description: expect.stringMatching(/terminal.*\/bin\/sh/i),
  })
  expect(t.body().messages[0].content).not.toMatch(/writes and commands need explicit approval/i)
  expect(t.io.ask).not.toHaveBeenCalled()
  expect(commands).toEqual(['pwd'])
  expect(t.body(1).messages.at(-1).content).toBe('project\nexit=0')
})
test.each(['1', '0', 'true'])(
  'only a valid local shell setting can enable execution (%s)',
  async (value) => {
    const t = setup(['run', 'test'], settings)
    t.io.env.FRIDAY_LOCAL_EXEC = value
    expect(await t.run()).toBe(0)
    expect(t.io.openBody).toHaveBeenCalledWith(expect.objectContaining({ exec: value === '1' }))
  },
)
test('trust covers all authorized actions in this chat, without consuming answers', async () => {
  const t = setup(
    ['chat', '--trust', '--remote'],
    settings,
    tool(),
    tool('sandbox_exec', { command: 'npm test' }),
    text('ok'),
    tool('fs_read', { path: 'credentials.json' }),
    text('done'),
  )
  const calls = remote(t)
  t.io.interactive = true
  const lines = ['go', 'read', '/exit']
  vi.mocked(t.io.ask).mockImplementation(async () => lines.shift())
  expect(await t.run()).toBe(0)
  expect(t.output()).toMatch(/full trust/i)
  expect(vi.mocked(t.io.ask).mock.calls).toEqual([['❯ '], ['❯ '], ['❯ ']])
  expect(calls.filter((c) => c.method === 'execute')).toHaveLength(3)
  expect(t.io.saveConfig).not.toHaveBeenCalled()
})
test('trust enables unattended sensitive actions for one run only', async () => {
  const t = setup(['run', '--trust', '--json', 'go'], settings, tool(), text('done'), tool())
  expect(await t.run()).toBe(0)
  expect(JSON.parse(t.output()).output).toBe('done')
  expect(await runCLI(['run', '--', '--trust'], t.io)).toBe(1)
  expect(t.io.ask).not.toHaveBeenCalled()
})
test('trust does not override disabled local terminal access', async () => {
  const t = setup(['run', '--trust', 'go'], settings, tool('sandbox_exec', { command: 'pwd' }))
  t.io.env.FRIDAY_LOCAL_EXEC = '0'
  expect(await t.run()).toBe(0)
  expect(t.body().tools.map((x: { function: { name: string } }) => x.function.name)).not.toContain(
    'sandbox_exec',
  )
  expect(JSON.parse(String(t.body(1).messages.at(-1).content)).error.code).toBe('UNKNOWN_TOOL')
  expect(t.io.ask).not.toHaveBeenCalled()
})
test.each([
  ['doctor', '--trust'],
  ['worker', '--trust'],
  ['chat', '--trust', '--trust'],
])('trust flag is scoped %#', async (...args) => {
  const t = setup(args, settings)
  expect(await t.run()).toBe(2)
  expect(t.wire).not.toHaveBeenCalled()
})
test.each(['chat', 'run'])('help explains trust for %s', async (command) => {
  const t = setup(['help', command])
  expect(await t.run()).toBe(0)
  expect(t.output()).toMatch(/--trust .*skip.*confirmation/i)
})

test('verbose edits identify the destination without printing file data', async () => {
  const t = setup(
    ['run', '--verbose', 'edit'],
    settings,
    tool('fs_write', { path: 'src/index.ts', content: 'private-text' }),
  )
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('fs.write("src/index.ts")')
  expect(t.errors()).not.toContain('private-text')
})
test.each([
  'config/prod.credentials.json',
  'API_TOKEN.txt',
  'google-service-account.json',
  'client_secret.json',
  'authorized_keys',
])('credential file names require review for %s', async (path) => {
  const t = setup(['run', 'read'], settings, tool('fs_read', { path }))
  expect(await t.run()).toBe(1)
  expect(t.errors()).toContain('denied')
})
test.each([
  'Dockerfile.prod',
  'build.gradle.kts',
  'build.rs',
  'setup.py',
  'config.json',
  'settings.yaml',
  'AGENTS.md',
  'friday.config.js',
])('configuration and build entry points require review for %s', async (path) => {
  const t = setup(['run', 'edit'], settings, tool('fs_write', { path, content: 'data' }))
  expect(await t.run()).toBe(1)
  expect(t.errors()).toContain('denied')
})

test.each([
  'pwd',
  ' pwd -P ',
  'pwd -L',
  'ls',
  'ls -la',
  'ls -l -a -h',
  'ls -1 ./',
  'ls -al .',
  'ls src',
  'ls -lh ./src/lib/',
  'ls -- docs',
  'git status',
  'git status -sb',
  'git\tstatus --short --branch',
  'git status --porcelain=v1',
  'git status --porcelain=v2 -uno',
  'git status --untracked-files=normal',
  'git status --porcelain',
  'git --version',
])('simple inspection %j runs without an approval or a TTY', async (command) => {
  const t = setup(
    ['run', '--json', '--remote', 'inspect'],
    settings,
    tool('sandbox_exec', { command }),
    text('done'),
  )
  const calls = remote(t)
  expect(await t.run()).toBe(0)
  expect(t.io.ask).not.toHaveBeenCalled()
  expect(calls.filter((c) => c.method === 'execute')).toMatchObject([
    { data: { action: { name: 'sandbox.exec', args: { command } } } },
  ])
  expect(t.body(1).messages.at(-1).content).toBe('exit=0')
})
test.each([
  '',
  ' ',
  'ls; pwd',
  'pwd && ls',
  'ls || echo hello',
  'ls > log',
  'ls | cat',
  'pwd &',
  'pwd\nls',
  'ls\n',
  'ls\r',
  'ls $(pwd)',
  'ls `pwd`',
  'ls $HOME',
  'ls ~',
  'ls *',
  'ls ..',
  'ls ../src',
  'ls /tmp',
  'ls ./../src',
  'ls .git',
  'ls .env',
  'ls secrets',
  'ls -L src',
  'ls -R',
  'ls --color=always',
  'ls src other',
  'ls -- -R',
  'ls -l -- ../',
  'ls src\\x',
  'ls\u00a0-a',
  'pwd -x',
  'pwd # note',
  '/bin/ls',
  'env ls',
  'cat note.txt',
  'git',
  'git -c alias.s=status s',
  'git status -c x',
  'git status --porcelain=v3',
  'git status --output=x',
  'git status --short; echo hi',
  'git status -- ../',
  'git status --ignored=oops',
  'git status -sb > status.txt',
  'git reset --hard',
  'git push',
  'git --version --help',
  'npm test',
  'rm file',
])('review the entire unrecognized command %j before dispatch', async (command) => {
  const t = setup(['run', '--remote', 'check'], settings, tool('sandbox_exec', { command }))
  const calls = remote(t)
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce('no')
  expect(await t.run()).toBe(1)
  expect(t.io.ask).toHaveBeenCalledWith(
    expect.stringContaining(JSON.stringify({ command })),
    expect.any(AbortSignal),
  )
  expect(calls.some((c) => c.method === 'execute')).toBe(false)
})
test('a safe command never approves the next command in the same turn', async () => {
  const t = setup(
    ['chat', '--remote'],
    settings,
    tool('sandbox_exec', { command: 'pwd' }),
    tool('sandbox_exec', { command: 'rm file' }),
  )
  const calls = remote(t)
  t.io.interactive = true
  const lines = ['go', 'n', '/exit']
  vi.mocked(t.io.ask).mockImplementation(async () => lines.shift())
  expect(await t.run()).toBe(0)
  expect(vi.mocked(t.io.ask).mock.calls).toEqual([
    ['❯ '],
    [expect.stringContaining('rm file'), expect.any(AbortSignal)],
    ['❯ '],
  ])
  expect(calls.filter((c) => c.method === 'execute')).toHaveLength(1)
})

test('interactive chat shows a distinct thinking phase per request, cyan tools and a green response', async () => {
  const t = setup(
    ['chat', '--remote'],
    settings,
    tool('sandbox_exec', { command: 'git status -sb' }),
    text('done'),
  )
  remote(t)
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce('go').mockResolvedValueOnce('/exit')
  expect(await t.run()).toBe(0)
  const ui = t.errors()
  expect(ui.match(/Thinking…/g)).toHaveLength(2)
  expect(ui).toContain('\x1b[35m✦ Thinking…\x1b[0m')
  expect(ui).toContain('\x1b[36m↳ Tool\x1b[0m  sandbox.exec("git status -sb")')
  expect(ui).toContain('\x1b[32m● Friday\x1b[0m')
  expect(ui.indexOf('Thinking')).toBeLessThan(ui.indexOf('Tool'))
  expect(ui.lastIndexOf('Thinking')).toBeGreaterThan(ui.indexOf('Tool'))
  expect(ui.lastIndexOf('Thinking')).toBeLessThan(ui.indexOf('Friday'))
  expect(t.output()).toContain('done')
  expect(t.output()).not.toContain('\x1b')
  expect(JSON.stringify(t.body(1))).not.toContain('Thinking…')
})
test('interactive run distinguishes review and denial from tools without printing write data to the trace', async () => {
  const t = setup(
    ['run', 'go'],
    settings,
    tool('fs_write', { path: 'package.json', content: 'private-text' }),
  )
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce('no')
  expect(await t.run()).toBe(1)
  expect(t.errors()).toContain('\x1b[36m↳ Tool\x1b[0m  fs.write("package.json")')
  expect(t.errors()).not.toContain('private-text')
  expect(t.io.ask).toHaveBeenCalledWith(
    expect.stringContaining('\x1b[33m'),
    expect.any(AbortSignal),
  )
  expect(t.errors()).toContain('\x1b[31mFriday Harness failed')
})
test.each([{ NO_COLOR: '1' }, { TERM: 'dumb' }])(
  'plain terminals keep the labels for %j',
  async (env) => {
    const t = setup(['run', 'go'], settings, tool('fs_read', { path: 'VERSION' }), text('done'))
    t.io.interactive = true
    Object.assign(t.io.env, env)
    expect(await t.run()).toBe(0)
    expect(t.errors()).toContain('Thinking…')
    expect(t.errors()).toContain('↳ Tool  fs.read("VERSION")')
    expect(t.errors()).toContain('● Friday')
    expect(t.errors() + t.output()).not.toContain('\x1b')
    expect(t.output()).toBe('done\n')
  },
)
test('streamed text gets one answer label and separates provider progress on stderr', async () => {
  const t = setup(['run', 'go'])
  t.io.interactive = true
  const frames = [
    { reasoning_content: 'provider-only' },
    { content: '' },
    { content: 'hello' },
    { content: ' world' },
  ]
  t.io.transport = async () =>
    new Response(
      frames
        .map(
          (delta, i) =>
            'data: ' +
            JSON.stringify({ choices: [{ delta, finish_reason: i === 3 ? 'stop' : null }] }) +
            '\n\n',
        )
        .join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  expect(await t.run()).toBe(0)
  expect(t.errors().match(/● Friday/g)).toHaveLength(1)
  expect(t.output()).toBe('hello world\n')
  expect(t.errors()).toContain('\x1b[35m  │ provider-only\x1b[0m')
  expect(t.output()).not.toContain('provider-only')
})
test('machine output is unstyled even for automatic terminal execution', async () => {
  const t = setup(
    ['run', '--remote', '--json', 'go'],
    settings,
    tool('sandbox_exec', { command: 'pwd' }),
    text('done'),
  )
  t.io.interactive = true
  remote(t)
  expect(await t.run()).toBe(0)
  expect(t.errors()).toBe('')
  expect(JSON.parse(t.output()).output).toBe('done')
})
test('a partial answer never merges into a tool label, and shell arguments stay out of verbose logs', async () => {
  const t = setup(
    ['run', '--remote', '--trust', '--verbose', 'go'],
    settings,
    {
      ...tool(),
      message: { ...tool('sandbox_exec', { command: 'echo private' }).message, content: 'first' },
    },
    text('ok'),
  )
  remote(t)
  t.io.interactive = true
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('\n\x1b[36m↳ Tool')
  expect(t.errors()).not.toContain('echo private')
  expect(t.output()).toBe('firstok\n')
})

test('help and the system prompt teach single inspections and honest confirmation boundaries', async () => {
  const help = setup(['--help'])
  expect(await help.run()).toBe(0)
  expect(help.output()).toMatch(/ls, pwd and git status/)
  const t = setup(['run', 'inspect'], settings)
  expect(await t.run()).toBe(0)
  expect(t.body().messages[0].content).toContain('one command at a time')
})

function sse(...steps: object[]) {
  const blocks = steps.map((choice) => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n')
  blocks.push('data: [DONE]\n\n')
  return blocks
}

test('the TTY receives each reasoning fragment before the next SSE read, then the answer on stdout', async () => {
  const t = setup(['run', 'go'])
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  const seen: string[] = []
  const blocks = sse(
    { delta: { reasoning_content: '检查' }, finish_reason: null },
    { delta: { reasoning_content: '文件。\n' }, finish_reason: null },
    { delta: { content: 'done' }, finish_reason: 'stop' },
  )
  t.io.transport = async () =>
    new Response(
      new ReadableStream(
        {
          pull(controller) {
            seen.push(t.errors())
            controller.enqueue(new TextEncoder().encode(blocks.shift()!))
          },
        },
        { highWaterMark: 0 },
      ),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  expect(await t.run()).toBe(0)
  expect(seen[1]).toBe('✦ Thinking…\n  │ 检查')
  expect(seen[2]).toBe('✦ Thinking…\n  │ 检查文件。\n')
  expect(t.errors()).toBe('✦ Thinking…\n  │ 检查文件。\n● Friday  ')
  expect(t.output()).toBe('done\n')
})
test('one turn separates public progress, tool request, receipt, next model call and answer', async () => {
  const read = tool('fs_read', { path: 'VERSION' })
  const t = setup(
    ['chat'],
    settings,
    { ...read, message: { ...read.message, reasoning_content: 'Checking VERSION.' } },
    { ...text(), message: { reasoning: 'Read complete.', content: 'done' } },
  )
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  vi.mocked(t.io.ask).mockResolvedValueOnce('inspect').mockResolvedValueOnce('/exit')
  let beforeNextCall = ''
  const send = t.io.transport!
  t.io.transport = async (url, init) => {
    if (t.wire.mock.calls.length === 1) beforeNextCall = t.errors()
    return send(url, init)
  }
  expect(await t.run()).toBe(0)
  expect(beforeNextCall).toBe(
    '✦ Thinking…\n  │ Checking VERSION.\n↳ Tool  fs.read("VERSION")\n↳ Result  fs.read\n  │ 1.0.1\n✦ Thinking…\n',
  )
  expect(t.errors()).toContain('  │ Read complete.\n● Friday  ')
  expect(JSON.stringify(t.body(1))).not.toContain('Checking VERSION.')
  expect(t.output()).not.toContain('Read complete.')
})
test('a late protocol error closes the streamed progress line before showing failure', async () => {
  const t = setup(['run', 'go'])
  t.io.interactive = true
  t.io.env.TERM = 'dumb'
  let calls = 0
  t.io.transport = async () => {
    calls++
    if (calls === 1)
      return new Response(
        sse({ delta: { reasoning_content: 'Partial update' }, finish_reason: null }).join(''),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    return new Response('', { status: 401 })
  }
  expect(await t.run()).toBe(1)
  expect(t.errors()).toContain('  │ Partial update')
  expect(t.errors()).toContain('Friday Harness failed')
  expect(t.errors()).not.toContain('Result')
  expect(t.output()).toBe('')
})
test.each([['run', 'go'], ['run', 'go', '--verbose'], ['run', 'go', '--json'], ['doctor']])(
  'redirects and machine channels never include reasoning or result bodies %#',
  async (...args) => {
    const read = tool('fs_read', { path: 'VERSION' })
    const answer = { ...text(), message: { reasoning_content: 'public update', content: 'done' } }
    const t = setup(args, settings, ...(args[0] === 'doctor' ? [answer] : [read, answer]))
    t.io.interactive = args.includes('--json') || args[0] === 'doctor'
    expect(await t.run()).toBe(0)
    expect(t.errors() + t.output()).not.toMatch(/public update|1\.0\.1|↳ Result|Thinking…/)
  },
)

test.each([
  ['hello\nworld\nexit=0', '↳ Result  exit=0\n  │ hello\n  │ world\n'],
  ['\nexit=0', '↳ Result  exit=0\n'],
  ['no file\nexit=2', '↳ Result  exit=2\n  │ no file\n'],
  ['first\nexit=0\nlast\nexit=7', '↳ Result  exit=7\n  │ first\n  │ exit=0\n  │ last\n'],
  ['OK', '↳ Result  sandbox.exec\n  │ OK\n'],
])('display the actual terminal result and final exit code for %j', async (result, view) => {
  const t = setup(
    ['run', '--remote', 'check'],
    settings,
    tool('sandbox_exec', { command: 'pwd' }),
    text('done'),
  )
  remote(t, result)
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain(view)
  expect(t.body(1).messages.at(-1).content).toBe(result)
  expect(t.output()).toBe('done\n')
})
test.each([
  ['fs_write', { path: 'a', content: 'private-text' }, 'written', '↳ Result  written\n'],
  ['fs_write', { path: 'a', content: 'private-text' }, 'WRITE_FAILED', '↳ Result  WRITE_FAILED\n'],
  ['fs_read', { path: 'a' }, 'NOT_FOUND', '↳ Result  NOT_FOUND\n'],
  ['fs_read', { path: 'a' }, '', '↳ Result  fs.read\n  │ (empty)\n'],
  [
    'fs_read',
    { path: 'credentials.json' },
    'private-text',
    '↳ Result  fs.read (sensitive content hidden)\n',
  ],
  ['fs_read', { path: '.env' }, 'ACCESS_DENIED', '↳ Result  ACCESS_DENIED\n'],
] as const)(
  'file result for %s %# omits request bodies and sensitive contents',
  async (name, args, result, view) => {
    const t = setup(['run', '--remote', '--trust', 'go'], settings, tool(name, args))
    remote(t, result)
    t.io.interactive = true
    t.io.env.NO_COLOR = '1'
    expect(await t.run()).toBe(0)
    expect(t.errors()).toContain(view)
    expect(t.errors()).not.toContain('private-text')
    expect(t.body(1).messages.at(-1).content).toBe(result)
  },
)
test('a nonzero command exit is visible even when the model answers successfully', async () => {
  const t = setup(['run', '--remote', 'go'], settings, tool('sandbox_exec', { command: 'ls' }))
  remote(t, 'error\nexit=1')
  t.io.interactive = true
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('\x1b[31m↳ Result\x1b[0m  exit=1')
})
test('a denied action never displays a result', async () => {
  const t = setup(['run', 'go'], settings, tool())
  t.io.interactive = true
  vi.mocked(t.io.ask).mockResolvedValueOnce('no')
  expect(await t.run()).toBe(1)
  expect(t.errors()).not.toContain('↳ Result')
})
test.each([false, true])(
  'keep shell status and raw observations intact when clipping output, verbose=%s',
  async (verbose) => {
    const t = setup(
      ['run', '--remote', 'check', ...(verbose ? ['--verbose'] : [])],
      settings,
      tool('sandbox_exec', { command: 'ls' }),
    )
    const result = Array.from({ length: 45 }, (_, i) => 'line-' + (i + 1)).join('\n') + '\nexit=3'
    remote(t, result)
    t.io.interactive = true
    expect(await t.run()).toBe(0)
    expect(t.errors()).toContain('exit=3')
    expect(t.errors()).toContain('line-' + (verbose ? 40 : 8) + '\n')
    expect(t.errors()).not.toContain('line-' + (verbose ? 41 : 9) + '\n')
    expect(t.errors()).toContain('… truncated')
    expect(t.body(1).messages.at(-1).content).toBe(result)
  },
)
test('clip very long single lines at a Unicode character boundary', async () => {
  const t = setup(['run', '--remote', 'check'], settings, tool('fs_read', { path: 'log' }))
  const result = 'a'.repeat(1199) + '🚀tail'
  remote(t, result)
  t.io.interactive = true
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('🚀')
  expect(t.errors()).toContain('… truncated')
  expect(t.errors()).not.toContain('tail')
  expect(t.body(1).messages.at(-1).content).toBe(result)
})

test('terminal previews remove injected controls and known credentials without changing the receipt', async () => {
  const t = setup(['run', '--remote', 'go'], settings, tool('sandbox_exec', { command: 'pwd' }))
  const result = '\x1b[2Jview\u202e\r\ncustom-token test-token ' + 'z'.repeat(40) + '\nexit=0'
  remote(t, result)
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('  │ view\n  │ [redacted] [redacted] [redacted]')
  expect(t.errors()).not.toMatch(/\x1b|\u202e|\r|custom-token|test-token|zzzz/)
  expect(t.body(1).messages.at(-1).content).toBe(result)
})
test('streamed progress masks a configured key across frames, indents continuation lines and preserves a pending suffix', async () => {
  const t = setup(['run', 'go'], settings)
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  const updates = ['\x1b[31mStart\ncu', 'stom-to', 'ken\n', '\u202eNext']
  t.io.transport = async () =>
    new Response(
      sse(
        ...updates.map((reasoning_content) => ({
          delta: { reasoning_content },
          finish_reason: null,
        })),
        { delta: { content: 'done' }, finish_reason: 'stop' },
      ).join(''),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('  │ Start\n  │ [redacted]\n  │ Next\n● Friday')
  expect(t.errors()).not.toMatch(/custom-token|\x1b|\u202e/)
})

test('interleaved model events keep reasoning and response text on separate lines', async () => {
  const t = setup(['run', 'go'])
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  const frames = sse(
    { delta: { content: 'start' }, finish_reason: null },
    { delta: { reasoning_content: 'Checking.' }, finish_reason: null },
    { delta: { content: ' end' }, finish_reason: 'stop' },
  )
  t.io.transport = async () =>
    new Response(frames.join(''), { headers: { 'Content-Type': 'text/event-stream' } })
  expect(await t.run()).toBe(0)
  expect(t.errors()).toBe('✦ Thinking…\n● Friday  \n✦ Thinking…\n  │ Checking.\n● Friday  ')
  expect(t.output()).toBe('start end\n')
})

test('tool previews mask credential assignments, authorization headers and private key blocks', async () => {
  const t = setup(
    ['run', '--remote', 'go', '--verbose'],
    settings,
    tool('sandbox_exec', { command: 'ls' }),
  )
  const result = [
    'ok',
    'APP_PASSWORD=a-secret',
    'Authorization: Bearer sample-only',
    '{"apiKey":"dont-print"}',
    '-----BEGIN PRIVATE KEY-----',
    'material',
    '-----END PRIVATE KEY-----',
    'final',
    'exit=0',
  ].join('\n')
  remote(t, result)
  t.io.interactive = true
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('  │ ok')
  expect(t.errors()).toContain('  │ final')
  expect(t.errors()).not.toMatch(/a-secret|sample-only|dont-print|material/)
  expect(t.body(1).messages.at(-1).content).toBe(result)
})
test('CLI help explains the longer result preview', async () => {
  const t = setup(['chat', '--help'])
  expect(await t.run()).toBe(0)
  expect(t.output()).toMatch(/--verbose.*longer tool previews/i)
})

test('local chat visibly shares this workspace and releases it on exit', async () => {
  const t = setup(['chat'])
  t.io.interactive = true
  const close = vi.fn()
  t.io.openBody = async () => ({ body: new MockBody(), close })
  vi.mocked(t.io.ask).mockResolvedValueOnce('/exit')
  expect(await t.run()).toBe(0)
  expect(t.output()).toContain('LocalBody (shared')
  expect(close).toHaveBeenCalledOnce()
  expect(t.wire).not.toHaveBeenCalled()
})
test('explicit bodyless mode never opens a target or provides tools', async () => {
  const t = setup(['run', '--no-body', 'hello'])
  expect(await t.run()).toBe(0)
  expect(t.io.openBody).not.toHaveBeenCalled()
  expect(t.body().tools).toBeUndefined()
  const chat = setup(['chat', '--no-body'])
  chat.io.interactive = true
  expect(await chat.run()).toBe(0)
  expect(chat.output()).toContain('No Body')
  for (const v of ['--local', '--trust']) {
    expect(await setup(['run', '--no-body', v, 'hi']).run()).toBe(2)
  }
})

test.each(['../outside', '/etc/passwd'])(
  'a shared workspace cannot approve a path outside the root (%s)',
  async (path) => {
    for (const extra of [[], ['--trust']]) {
      const t = setup(['run', 'edit', ...extra], settings, tool('fs_write', { path, content: 'v' }))
      t.io.interactive = true
      const body = new MockBody()
      t.io.openBody = async () => ({ body, close: vi.fn() })
      expect(await t.run()).toBe(0)
      expect(t.io.ask).not.toHaveBeenCalled()
      expect(body.calls).toEqual([])
      // The model learns why and can choose a path that works.
      expect(t.body(1).messages.at(-1).content).toContain('INVALID_PATH')
    }
  },
)
test('a rejected tool shows its error before the answer even with missing arguments', async () => {
  const t = setup(['run', 'go'], settings, tool('fs_read', {}), text('done'))
  t.io.interactive = true
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain('\x1b[31m↳ Result\x1b[0m  fs.read')
  expect(t.errors()).toContain('INVALID_ARGUMENTS')
})
test('the default turn has no three hundred step limit', async () => {
  const t = setup(
    ['run', 'loop'],
    undefined,
    ...Array.from({ length: 305 }, () => tool('fs_read', { path: 'VERSION' })),
    text('done'),
  )
  expect(await t.run()).toBe(0)
  expect(t.output()).toContain('done')
  expect(t.wire).toHaveBeenCalledTimes(306)
}, 30000)

test('a system message goes to the progress stream and never into the answer', async () => {
  const t = setup(['chat'], settings, ...Array.from({ length: 8 }, () => text()))
  t.io.interactive = true
  t.io.env.NO_COLOR = '1'
  for (const topic of ['a', 'b', 'c', 'd'])
    vi.mocked(t.io.ask).mockResolvedValueOnce(topic.repeat(20000))
  vi.mocked(t.io.ask).mockResolvedValueOnce('/exit')
  expect(await t.run()).toBe(0)
  expect(t.errors()).toContain(
    '  │ This conversation is long. Condensing older content…\n✦ Thinking…\n',
  )
  expect(t.output()).not.toContain('Condensing')
})

test('a turn that reaches its time limit stops its review and keeps the chat open', async () => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const t = setup(['chat'], settings, tool())
  t.io.interactive = true
  const lines = ['write', undefined, '/exit']
  t.io.ask = vi.fn(async (_prompt, signal) => {
    const line = lines.shift()
    if (signal) await vi.advanceTimersByTimeAsync(999 * 60000)
    return line
  })
  expect(await t.run()).toBe(0)
  expect(lines).toHaveLength(0)
  expect(t.errors()).toContain('Time limit reached')
  expect(t.wire).toHaveBeenCalledOnce()
})
