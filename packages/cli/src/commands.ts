import {
  connectRemote,
  settings,
  serveDocker,
  type Managed,
  type Binding,
  type RemoteOptions,
} from '@friday/body'
import { needsReview } from './permissions.js'
import { parse } from './syntax.js'
import { registry, BodyError, type Target } from './registry.js'
import { createFridaySession, type FridayOptions } from '@friday/agent'
import type { Action } from '@friday/protocol'

export interface ConsoleIO {
  env: Record<string, string | undefined>
  now(): number
  interactive: boolean
  readBodies?(): string | undefined
  saveBodies?(data: string): void
  readConfig(): string | undefined
  saveConfig(value: string): void
  write(text: string): void
  error(text: string): void
  ask(prompt: string): Promise<string | undefined>
  openBody?(options: Target & { scope: Binding; exec: boolean }): Promise<Managed>
  waitForStop?(): Promise<void>
  bodyTransport?: RemoteOptions['transport']
  transport?: FridayOptions['transport']
}

const clean = (value: string) =>
  value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')

function visible(value: unknown) {
  return JSON.stringify(value).replace(
    /[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  )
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
    body: { type: 'local' },
  }
}
function profile(raw: string) {
  const config = JSON.parse(raw)
  const { provider } = config
  const body = config.body ?? config.hands
  const fields = ['type', 'baseURL', 'apiKeyEnv', 'model', 'stream', 'tokenParameter', 'timeoutMs']
  if (
    provider.type !== 'openai-compatible' ||
    (body.type !== 'mock' && !(config.body && body.type === 'local')) ||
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
  let machine = argv
    .slice(0, argv.includes('--') ? argv.indexOf('--') : argv.length)
    .includes('--json')
  function fail(code: string, message: string) {
    if (machine) io.write(JSON.stringify({ status: 'failed', output: code }) + '\n')
    else io.error(message + '\n')
    return 2
  }
  try {
    const args = parse(argv)
    if (args.helpText !== undefined) {
      io.write(args.helpText)
      return 0
    }
    const { command, json, verbose, trust } = args
    if (command === 'body') {
      diagnostic = 'REGISTRY_IO'
      registry(io, args).manage()
      return 0
    }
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
    let record: string | undefined
    let managed: Managed | undefined
    try {
      let adapter: Partial<FridayOptions> = {}
      let label = '',
        destination = ''
      const target = probe ? undefined : registry(io, args).resolve()
      if (target) {
        const local = target.type === 'local'
        const remote = target.type === 'remote'
        const exec = local
          ? (io.env.FRIDAY_LOCAL_EXEC ?? '1') === '1'
          : io.env.FRIDAY_BODY_EXEC === '1'
        label = local
          ? 'LocalBody'
          : remote
            ? 'Remote Docker'
            : target.type === 'ssh'
              ? 'SSH ' + target.target
              : 'Local Docker'
        destination = remote ? 'remote' : label
        diagnostic = 'BODY_UNAVAILABLE'
        let scope: Binding
        let body
        if (remote) {
          const auth = settings(io.env)
          scope = auth.scope
          body = await connectRemote({
            ...auth,
            url: io.env.FRIDAY_BODY_URL!,
            transport: io.bodyTransport,
          })
        } else {
          scope = {
            tenant: 'local',
            workspace: 'workspace',
            principal: 'user',
            session: crypto.randomUUID(),
          }
          managed = await io.openBody!({
            ...target,
            scope,
            exec,
          })
          body = managed.body
        }
        adapter = {
          body,
          scope: { ...scope, run: crypto.randomUUID() },
          reviewReads: true,
          tools: [{ name: 'sandbox.exec', fields: ['command'], write: true, approval: true }],
          grants:
            local && !exec ? ['fs.read', 'fs.write'] : ['fs.read', 'fs.write', 'sandbox.exec'],
          prompt: {
            projectRules: local
              ? 'LocalBody operates on real files in the current project. Use relative paths. Writes persist. Host commands are not sandboxed. Use file tools for routine edits. Friday handles review for sensitive operations.'
              : (remote ? 'Remote Docker' : 'Docker') +
                ' workspace at /workspace. Use relative file paths. Commands run in the container with no external network. Use file tools for routine edits. Friday handles review for sensitive operations.',
          },
        }
      }
      diagnostic = 'INVALID_CONFIG'
      const session = createFridaySession({
        ...provider,
        apiKey,
        model,
        transport: io.transport,
        limits: probe ? { steps: 1, reserve: 64 } : {},
        ...adapter,
        onEvent(event) {
          if (!json && !probe && event.type === 'text.delta') io.write(clean(event.text))
          if ((chat || verbose) && event.type === 'completed' && event.reply.kind === 'tool') {
            const { name, args } = event.reply.action
            const detail = typeof args.path === 'string' ? '(' + visible(args.path) + ')' : ''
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
        if (trust || !needsReview(action)) return true
        if (!io.interactive || json) return false
        const host = action.name === 'sandbox.exec' && target?.type === 'local'
        const context = host ? 'LocalBody (unsandboxed host command)' : destination
        const reply = await io.ask(
          'Approve ' + context + ' ' + action.name + ' ' + visible(action.args) + '? [y/N] ',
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
            label +
            (trust ? '  ·  FULL TRUST' : '') +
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
        if (json) record = JSON.stringify({ model, status, output, steps, used }) + '\n'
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
    } finally {
      try {
        await managed?.close()
      } catch {
        throw new BodyError('CLEANUP_FAILED')
      }
      if (record) io.write(record)
    }
  } catch (error) {
    if (error instanceof BodyError) diagnostic = error.message
    return fail(diagnostic, diagnostic)
  }
}
