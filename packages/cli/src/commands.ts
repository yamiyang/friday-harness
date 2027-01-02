import { clean, visible, display } from './display.js'
import {
  needsReview,
  connectRemote,
  settings,
  serveDocker,
  createLocalPolicy,
  listBodies,
  localPolicyActive,
  type LocalPolicy,
  type Managed,
  type Binding,
  type RemoteOptions,
} from '@friday/body'
import { parse } from './syntax.js'
import { registry, BodyError, type Target } from './registry.js'
import {
  issueTransfer,
  transferOwner,
  type BodyGrant,
  createContextArchive,
  createFridaySession,
  type FridayOptions,
} from '@friday/agent'
import { BODY_TOOLS, type Action } from '@friday/protocol'

export interface ConsoleIO {
  env: Record<string, string | undefined>
  now(): number
  interactive: boolean
  readPolicy?(being?: string, body?: Target): LocalPolicy
  savePolicy?(policy: LocalPolicy, being?: string, body?: Target): void
  readBodies?(): string | undefined
  saveBodies?(data: string): void
  readConfig(): string | undefined
  saveConfig(value: string): void
  write(text: string): void
  error(text: string): void
  /** Resolves to undefined when the input closes or the signal aborts. */
  ask(prompt: string, signal?: AbortSignal): Promise<string | undefined>
  openBody?(options: Target & { scope: Binding; exec: boolean }): Promise<Managed>
  waitForStop?(): Promise<void>
  bodyTransport?: RemoteOptions['transport']
  transport?: FridayOptions['transport']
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

const modes = {
  none: 'Not lent.',
  private: 'Every action runs without confirmation.',
  shared: 'Sensitive actions need confirmation.',
  borrowed: 'Every action needs confirmation until the lease ends.',
}
function lease(policy: LocalPolicy) {
  return policy.relationship === 'borrowed'
    ? ' · until ' + new Date(policy.expiresAt).toISOString()
    : ''
}
function mode(
  io: ConsoleIO,
  {
    prompt: name,
    hours,
    being,
    body,
    json,
  }: { prompt?: string; hours?: string; being?: string; body?: string; json?: boolean },
) {
  let policy: LocalPolicy
  let target: Target | undefined
  if (body !== undefined && body !== 'local') {
    target = listBodies(io.readBodies?.(), io.env).find((item) => item.name === body)
    if (!target) throw new BodyError('BODY_NOT_FOUND')
    // Friday Harness selects one target per run and reviews it there.
    if (being === undefined) throw new BodyError('BEING_REQUIRED')
  }
  if (name === undefined) {
    if (hours !== undefined) throw new BodyError('INVALID_LOCAL_POLICY')
    policy = io.readPolicy!(being, target)
  } else {
    policy = createLocalPolicy(name, hours === undefined ? undefined : Number(hours))
    try {
      io.savePolicy!(policy, being, target)
    } catch {
      throw new BodyError('POLICY_IO')
    }
  }
  const active = localPolicyActive(policy)
  io.write(
    (json
      ? JSON.stringify({ being, body: target?.name, ...policy, active })
      : (being === undefined ? '' : clean(being) + ' · ') +
        (target ? target.name + ' · ' : '') +
        policy.relationship +
        lease(policy) +
        '\n' +
        (active || policy.relationship === 'none'
          ? modes[policy.relationship]
          : 'The lease has ended. This Body is unavailable.')) + '\n',
  )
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
    if (args.key === 'body mode') {
      diagnostic = 'INVALID_LOCAL_POLICY'
      mode(io, args)
      return 0
    }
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
      io.error('TTY required for chat. Use friday run instead.\n')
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
      return fail('INVALID_CONFIG', 'Run friday init or set FRIDAY_BASE_URL and FRIDAY_MODEL.')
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
    let localGrant: BodyGrant | undefined
    let managed: Managed | undefined
    try {
      let adapter: Partial<FridayOptions> = { bodyAccess: null }
      let label = 'No Body',
        destination = ''
      const target = probe || args['no-body'] ? undefined : registry(io, args).resolve()
      if (target) {
        const local = target.type === 'local'
        const remote = target.type === 'remote'
        diagnostic = 'INVALID_LOCAL_POLICY'
        const policy: LocalPolicy = (local && io.readPolicy?.()) || { relationship: 'shared' }
        if (policy.relationship === 'none')
          return fail(
            'BODY_NOT_LENT',
            'LocalBody is not lent to Friday Harness. Choose a mode with friday body mode or pass --no-body.',
          )
        if (!localPolicyActive(policy))
          return fail(
            'BODY_LEASE_EXPIRED',
            'The LocalBody lease has ended. Renew it with friday body mode borrowed --hours N, choose another mode or pass --no-body.',
          )
        const exec = local
          ? (io.env.FRIDAY_LOCAL_EXEC ?? '1') === '1'
          : io.env.FRIDAY_BODY_EXEC === '1'
        label = local
          ? 'LocalBody (' + policy.relationship + ' · current directory' + lease(policy) + ')'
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
            principal: local ? 'friday' : 'user',
            session: crypto.randomUUID(),
          }
          managed = await io.openBody!({
            ...target,
            scope: local ? transferOwner(policy, scope) : scope,
            exec,
          })
          body = managed.body
        }
        if (local) localGrant = issueTransfer(body, policy, scope, { exec, trust })
        adapter = {
          ...(localGrant
            ? { bodyAccess: localGrant }
            : {
                body,
                reviewReads: true,
                tools: [
                  {
                    name: 'sandbox.exec',
                    fields: ['command', 'cwd'],
                    optional: ['cwd'],
                    write: true,
                    approval: true,
                  },
                ],
                grants: [...BODY_TOOLS],
              }),
          scope: { ...scope, run: crypto.randomUUID() },
          prompt: {
            projectRules: local
              ? 'LocalBody operates on real files in the current project. Use relative paths. Search with fs.grep, fs.glob or fs.list before reading, read large files with fs.read offset and limit, and make focused changes with fs.edit or fs.apply_patch instead of rewriting whole files. Writes persist. Host commands are not sandboxed. For terminal inspections, request one command at a time, such as ls, pwd or git status. Friday handles confirmation.'
              : (remote ? 'Remote Docker' : 'Docker') +
                ' workspace at /workspace. Use relative file paths. Search with fs.grep, fs.glob or fs.list before reading, read large files with fs.read offset and limit, and make focused changes with fs.edit or fs.apply_patch instead of rewriting whole files. Commands run in the container with no external network. For terminal inspections, request one command at a time, such as ls, pwd or git status. Friday handles confirmation.',
          },
        }
      }
      diagnostic = 'INVALID_CONFIG'
      const ui = display(io, Boolean(json || probe), Boolean(verbose), apiKey)
      const session = createFridaySession({
        ...provider,
        apiKey,
        model,
        transport: io.transport,
        ...(probe ? { limits: { steps: 1, reserve: 64 } } : { archive: createContextArchive() }),
        ...adapter,
        onModelStart: ui.onModelStart,
        onToolResult: ui.onToolResult,
        onEvent: ui.onEvent,
      })
      diagnostic = 'CLI_ERROR'
      let closed = false
      let uncertain = false
      const hint =
        'Write outcome unknown. Use /reconcile to check the original receipt or /exit to stop.\n'
      async function review(action: Action, signal: AbortSignal) {
        if (trust || (localGrant?.approval !== 'always' && !needsReview(action))) return true
        if (!io.interactive || json) return false
        const host = action.name === 'sandbox.exec' && target?.type === 'local'
        const context = host ? 'LocalBody (unsandboxed host command)' : destination
        const reply = await io.ask(
          ui.approval(
            'Approve ' + context + ' ' + action.name + ' ' + visible(action.args) + '? [y/N] ',
          ),
          signal,
        )
        if (reply === undefined) {
          closed = !signal.aborted
          return false
        }
        return /^(y|yes)$/i.test(reply.trim())
      }
      if (chat)
        io.write(
          'Friday Harness  ·  ' +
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
          // Only the time limit cancels a turn here.
          const reason = status === 'cancelled' ? 'turn_timeout' : output
          if (!ok) io.error(ui.failure(reason, state.limits.steps))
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
        localGrant?.revoke()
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
