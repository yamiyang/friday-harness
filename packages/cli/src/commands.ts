import { connectRemote, settings, serveDocker, type RemoteOptions } from '@friday/body'
import { parseArgs } from 'node:util'
import { createFridaySession, type FridayOptions } from '@friday/agent'
import type { Action } from '@friday/protocol'

export interface ConsoleIO {
  env: Record<string, string | undefined>
  now(): number
  interactive: boolean
  readConfig(): string | undefined
  saveConfig(value: string): void
  write(text: string): void
  error(text: string): void
  ask(prompt: string): Promise<string | undefined>
  waitForStop?(): Promise<void>
  bodyTransport?: RemoteOptions['transport']
  transport?: FridayOptions['transport']
}

const help = `FridAI  ·  Mock Body by default

  fridai init                         Create a local profile without a key
  fridai doctor [--json]              Send one live model probe
  fridai run "prompt" [--json]        Run a single task
  fridai chat                         Start an interactive session

  fridai worker                       Serve one Docker workspace on loopback

Add --remote to run or chat to use a configured Docker worker.
The friday alias supports every command, including friday run and friday chat.
Use --model ID to override the model or --verbose for diagnostics.
Model calls can incur charges. Only an interactive reviewer can approve writes.
`
const clean = (value: string) =>
  value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')

function visible(value: unknown) {
  return JSON.stringify(value).replace(
    /[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      model: { type: 'string' },
      remote: { type: 'boolean' },
      verbose: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  })
  const [command = 'help', prompt] = positionals
  if (values.help || command === 'help') return
  if (
    !['init', 'run', 'doctor', 'chat', 'worker'].includes(command) ||
    (command === 'run' ? positionals.length !== 2 || !prompt!.trim() : positionals.length !== 1) ||
    ((command === 'init' || command === 'worker') && Object.keys(values).length) ||
    (command === 'doctor' && values.remote) ||
    (values.json && (values.verbose || command === 'chat'))
  )
    throw Error()
  return { command, prompt, ...values }
}

function template(env: ConsoleIO['env']) {
  return {
    provider: {
      type: 'openai-compatible',
      baseURL: env.FRIDAY_BASE_URL ?? 'https://gateway.example/v1',
      model: env.FRIDAY_MODEL ?? 'your-model-id',
      apiKeyEnv: 'FRIDAY_API_KEY',
      stream: true,
    },
    body: { type: 'mock' },
  }
}
function profile(raw: string) {
  const config = JSON.parse(raw)
  const { provider } = config
  const body = config.body ?? config.hands
  const fields = ['type', 'baseURL', 'apiKeyEnv', 'model', 'stream', 'tokenParameter', 'timeoutMs']
  if (
    provider.type !== 'openai-compatible' ||
    body.type !== 'mock' ||
    Object.keys(config).length !== 2 ||
    Object.keys(body).length !== 1 ||
    Object.keys(provider).some((k) => !fields.includes(k)) ||
    typeof provider.apiKeyEnv !== 'string' ||
    !/^[A-Za-z_][A-Za-z_0-9]*$/.test(provider.apiKeyEnv) ||
    typeof provider.baseURL !== 'string' ||
    typeof provider.model !== 'string'
  )
    throw Error()
  return provider as Pick<
    FridayOptions,
    'baseURL' | 'model' | 'stream' | 'tokenParameter' | 'timeoutMs'
  > & { apiKeyEnv: string }
}

export async function runCLI(argv: string[], io: ConsoleIO): Promise<number> {
  let diagnostic = 'USAGE'
  let machine = false
  function fail(code: string, message: string) {
    if (machine) io.write(JSON.stringify({ status: 'failed', output: code }) + '\n')
    else io.error(message + '\n')
    return 2
  }
  try {
    const args = parse(argv)
    if (!args) {
      io.write(help)
      return 0
    }
    const { command, json, verbose, remote } = args
    if (command === 'worker') {
      diagnostic = 'WORKER_ERROR'
      const host = await serveDocker(io.env)
      try {
        io.write('Docker worker listening on 127.0.0.1:' + host.port + '\n')
        await io.waitForStop!()
      } finally {
        await host.close()
      }
      return 0
    }
    machine = Boolean(json)
    const chat = command === 'chat',
      probe = command === 'doctor'
    if (chat && !io.interactive) {
      io.error('TTY required for chat. Use fridai run instead.\n')
      return 2
    }
    diagnostic = 'CONFIG_IO'
    const raw = io.readConfig()
    diagnostic = 'INVALID_CONFIG'
    if (command === 'init') {
      if (raw !== undefined) {
        io.error('CONFIG_EXISTS\n')
        return 2
      }
      const data = template(io.env)
      // Validate before persisting a URL. Construction performs no request.
      createFridaySession({ ...data.provider, apiKey: 'placeholder' })
      diagnostic = 'CONFIG_IO'
      io.saveConfig(JSON.stringify(data, null, 2) + '\n')
      io.write(
        'Created ~/.friday/config.json. Check the base URL and model and set FRIDAY_API_KEY.\n',
      )
      return 0
    }
    const provider = raw === undefined ? template(io.env).provider : profile(raw)
    if (raw === undefined && (!io.env.FRIDAY_BASE_URL || !(args.model ?? io.env.FRIDAY_MODEL)))
      return fail('INVALID_CONFIG', 'Run fridai init or set FRIDAY_BASE_URL and FRIDAY_MODEL.')
    const model = args.model ?? provider.model
    if (new URL(provider.baseURL).hostname === 'gateway.example' || model === 'your-model-id')
      return fail(
        'INVALID_CONFIG',
        'Replace the placeholders in ~/.friday/config.json before calling a model.',
      )
    const apiKey = io.env[provider.apiKeyEnv]
    if (!apiKey)
      return fail('MISSING_API_KEY', 'Set ' + provider.apiKeyEnv + ' before calling the model.')
    if (apiKey === io.env.FRIDAY_BODY_TOKEN) throw Error()
    let adapter: Partial<FridayOptions> = {}
    if (remote) {
      diagnostic = 'BODY_UNAVAILABLE'
      const auth = settings(io.env)
      const body = await connectRemote({
        ...auth,
        url: io.env.FRIDAY_BODY_URL!,
        transport: io.bodyTransport,
      })
      adapter = {
        body,
        scope: { ...auth.scope, run: crypto.randomUUID() },
        tools: [{ name: 'sandbox.exec', fields: ['command'], write: true, approval: true }],
        grants: ['fs.read', 'fs.write', 'sandbox.exec'],
        prompt: {
          projectRules:
            'Remote Docker workspace at /workspace. Use relative file paths. Commands run in the container with no external network. Writes and commands need explicit approval.',
        },
      }
    }
    const session = createFridaySession({
      ...provider,
      apiKey,
      model,
      transport: io.transport,
      prompt: probe ? undefined : {},
      grants: probe ? [] : ['fs.write', 'fs.read'],
      files: { VERSION: '1.0.1' },
      limits: probe ? { steps: 1, reserve: 64 } : {},
      ...adapter,
      onEvent(event) {
        if (!json && !probe && event.type === 'text.delta') io.write(clean(event.text))
        if ((chat || verbose) && event.type === 'completed' && event.reply.kind === 'tool') {
          const { name, args } = event.reply.action
          const detail =
            name === 'fs.read' && typeof args.path === 'string'
              ? '(' + visible(args.path) + ')'
              : ''
          io.error('Requested ' + name + detail + '\n')
        }
      },
    })
    diagnostic = 'CLI_ERROR'
    let closed = false
    let uncertain = false
    const hint =
      'Write outcome unknown. Use /reconcile to check the original receipt or /exit to stop.\n'
    async function review(action: Action) {
      if (!io.interactive || json) return false
      const reply = await io.ask(
        (remote ? 'Approve remote ' : 'Approve virtual ') +
          action.name +
          ' ' +
          visible(action.args) +
          '? [y/N] ',
      )
      if (reply === undefined) {
        closed = true
        return false
      }
      return /^(y|yes)$/i.test(reply.trim())
    }
    if (chat)
      io.write(
        'FridAI  ·  ' +
          clean(model) +
          '  ·  ' +
          (remote ? 'Remote Docker' : 'Mock Body') +
          '  ·  /exit to quit\n',
      )
    do {
      let input = probe ? 'Reply with OK.' : args.prompt!
      if (chat) {
        const line = await io.ask('❯ ')
        if (line === undefined || line.trim() === '/exit') return 0
        if (!line.trim()) continue
        input = line
      }
      const start = io.now()
      if (uncertain && input.trim() !== '/reconcile') {
        io.error(hint)
        continue
      }
      const state = uncertain
        ? await session.reconcileBody(review).catch(() => undefined)
        : await session.send(input, review)
      if (!state || (chat && state.status === 'needs_reconciliation')) {
        uncertain = true
        io.error(hint)
        continue
      }
      uncertain = false
      const { status, output, step: steps, used } = state
      const ok = status === 'completed'
      if (json) io.write(JSON.stringify({ model, status, output, steps, used }) + '\n')
      else {
        if (!ok) io.error('FridAI failed · ' + output + '\n')
        else io.write(probe ? 'Connected · ' + clean(model) + '\n' : '\n')
        if (chat || verbose) {
          const elapsed = Math.round(io.now() - start)
          io.error(
            steps +
              (steps === 1 ? ' step' : ' steps') +
              ' · ' +
              used +
              ' output tokens · ' +
              elapsed +
              ' ms\n',
          )
        }
      }
      if (!chat) return ok ? 0 : 1
      if (closed) return 0
    } while (true)
  } catch {
    return fail(diagnostic, diagnostic)
  }
}
