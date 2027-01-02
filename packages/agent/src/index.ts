import type { ChatInput } from '@friday/protocol'
import { compileContext, resolveManifest, systemPrompt, type PromptOptions } from '@friday/harness'
import { collect, place, register } from './context.js'
import { unless } from './deadline.js'
export type { ContextProvider, ContextFragment } from './context.js'
import {
  compactor,
  RECALL,
  STOPPED,
  type Ask,
  type CompactionEvent,
  type ContextArchive,
} from './compaction.js'
export {
  createContextArchive,
  prepareCompaction,
  PREPARE_AT,
  type Ask,
  type CompactionEvent,
  type ContextArchive,
  type ContextBlock,
  type ContextMessage,
  type PrepareOptions,
} from './compaction.js'
import { explainFailure, localize, type AgentEvent } from './notice.js'
export { explainFailure, localize, type AgentEvent } from './notice.js'
import {
  createBudget,
  DEFAULT_BUDGET_THRESHOLDS,
  validateBudget,
  type BudgetOptions,
  type BudgetTracker,
} from './budget.js'
export {
  createBudget,
  validateBudget,
  DEFAULT_BUDGET_THRESHOLDS,
  type BudgetOptions,
  type BudgetLimits,
  type BudgetState,
  type BudgetTracker,
} from './budget.js'
export {
  createTurnQueue,
  type TurnPriority,
  type TurnJobStatus,
  type TurnJobResult,
  type TurnJob,
  type TurnHandle,
  type TurnQueueEvent,
  type TurnQueueOptions,
  type TurnQueue,
} from './queue.js'
import { routeTools } from './tools.js'
export type { ToolProvider, HostTool, ToolContext } from './tools.js'
import { plan, registry, type Plugin, type Contributions } from './extensions.js'
export type { Plugin, PluginBindings, Contributions } from './extensions.js'
import { MemoryStore } from '@friday/memory'
import { bindAccess, type BodyGrant, type BodyGrantSet } from './access.js'
export {
  createBodyAuthority,
  combineBodyGrants,
  type NamedGrant,
  type BodyGrantSet,
  ownerReview,
  parseConsent,
  selectBody,
  type Consent,
  type ConsentOptions,
  type ConsentRequest,
  type VerifyOwner,
  type BodyGrant,
  type BodyPermission,
  type BodyApproval,
  type BodyCapability,
} from './access.js'
export {
  bodyTransfers,
  transferOwner,
  issueTransfer,
  type BodyTransfers,
  type BodyTransferOptions,
  type BodyConnection,
  type OpenedBody,
  type BodyTarget,
  type BodyTransferStatus,
  type LocalPolicy,
} from './transfer.js'
import { LocalBody } from '@friday/body'
import {
  BODY_FILE_TOOLS,
  digest,
  IMAGE_UNITS,
  turnUnits,
  type Body,
  type BodyEvent,
  type Tool,
  type State,
  scopeKey,
  type Limits,
  type Scope,
  type ModelProvider,
  type Turn,
  type Action,
  type History,
  type ImageAttachment,
} from '@friday/protocol'
import { openAICompatible, type CompatibleOptions } from '@friday/provider-compatible'
import { type AsyncPorts, asyncCoordinator, journal, discoverBody } from '@friday/runtime'

export {
  ToolFailure,
  type ToolErrorCode,
  type Body,
  type BodyEvent,
  type BodyRequest,
  type BodyStatus,
} from '@friday/protocol'

export { openAICompatible }
export {
  chatGPTAuthorization,
  openAIChatGPT,
  type ChatGPTOptions,
} from '@friday/provider-compatible'
export type { CompatibleOptions, PromptOptions }
export type {
  ModelProvider,
  ModelEvent,
  Tool,
  Action,
  Reply,
  Scope,
  State,
  Limits,
  Turn,
  ChatInput,
  RunEvent,
  ImageAttachment,
  ImageMime,
} from '@friday/protocol'

export interface HistoryUsage {
  /** UTF-16 units the fitted history, recent turns and summaries take. */
  size: number
  /** UTF-16 units available for them. */
  room: number
  /** Tool names allowed in this conversation. */
  allowed: readonly string[]
}
export interface FridayOptions extends CompatibleOptions, RunOptions {}
export interface InjectedOptions extends RunOptions {
  provider: ModelProvider
  providerId?: string
}
export type AgentOptions = FridayOptions | InjectedOptions

export interface RunOptions extends Contributions {
  plugins?: readonly Plugin[]
  extensionTimeoutMs?: number
  /** Wall-clock limit for one turn, including reviews. Defaults to 999 minutes. */
  turnTimeoutMs?: number
  instructionProviders?: readonly string[]
  /** Completed chat pairs from the same authorized conversation, oldest first. */
  previous?: readonly Turn[]
  /** Images attached to the current user message. */
  images?: readonly ImageAttachment[]
  /**
   * Record of this authorized conversation. Supplying one condenses old history
   * when the context fills up and lets the model read the original text back.
   */
  archive?: ContextArchive
  onCompaction?: (event: CompactionEvent) => void
  /** Reports the history space in use and available after each fitted request. */
  onHistory?: (usage: HistoryUsage) => void
  prompt?: PromptOptions
  body?: Body
  bodyAccess?: BodyGrant | BodyGrantSet | null
  tools?: Tool[]
  /** Receives a detached action and its committed result before the next model request. */
  onToolResult?: (action: Action, result: string, failed?: true) => void
  onBodyEvent?: (event: Extract<BodyEvent, { type: 'progress' }>) => void
  scope?: Scope
  grants?: string[]
  reviewReads?: boolean
  root?: string
  limits?: Partial<Limits>
  /**
   * Step, wall-clock and token budgets with one-time reminders before exhaustion.
   * Maps onto limits.steps/tokens and turnTimeoutMs; conflicting values are rejected.
   */
  budget?: BudgetOptions
  reasoningEffort?: () => ChatInput['reasoningEffort']
  onModelStart?: () => void
  /** Model output in order, plus `system` messages from the agent itself. */
  onEvent?: (event: AgentEvent) => void
}

const imageMimes = new Set<string>(['image/png', 'image/jpeg', 'image/webp'])
// Copy only the two attachment fields. Reject malformed data at the boundary.
function attachments(value: unknown, error: string): ImageAttachment[] | undefined {
  if (value === undefined) return undefined
  if (
    !Array.isArray(value) ||
    !value.every(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        imageMimes.has(item.mime) &&
        typeof item.data === 'string' &&
        item.data.length > 0,
    )
  )
    throw Error(error)
  if (!value.length) return undefined
  return value.map(({ mime, data }) => ({ mime, data }))
}
// Project only the text and image fields. Restoring a conversation never replays an action,
// grants a tool or changes the system prompt. Only the contiguous recent tail fits.
function recent(limit: number, history: readonly Turn[] = []): Turn[] {
  if (!Array.isArray(history)) throw Error('INVALID_HISTORY')
  const selected: Turn[] = []
  let size = 1 // Opening bracket. Charge a separator or final bracket per pair.
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i]
    if (typeof item?.user !== 'string' || typeof item.assistant !== 'string')
      throw Error('INVALID_HISTORY')
    const images = attachments(item.images, 'INVALID_HISTORY')
    const turn: Turn = images
      ? { user: item.user, assistant: item.assistant, images }
      : { user: item.user, assistant: item.assistant }
    size += turnUnits(turn) + 1
    if (size > limit) break
    selected.push(turn)
  }
  return selected.reverse()
}

// A stopped turn keeps its partial output, reason and committed tool calls for the next turn.
function stoppedAssistant(reason: string, partial: string, history: readonly History[]) {
  const lines = [STOPPED + 'Reason: ' + reason]
  if (partial) lines.push('Text produced before the stop:\n' + partial)
  if (history.length) {
    lines.push(`It made ${history.length} tool calls before the stop:`)
    for (const entry of history)
      lines.push(entry.action.name + ' ' + JSON.stringify(entry.action.args) + '\n' + entry.result)
  }
  lines.push(']')
  return lines.join('\n')
}

function bindModel(options: AgentOptions) {
  if ('provider' in options) {
    if ('apiKey' in options || 'baseURL' in options || 'model' in options)
      throw Error('AMBIGUOUS_PROVIDER')
    const id = options.providerId ?? 'injected@1'
    if (typeof options.provider?.generate !== 'function' || typeof id !== 'string' || !id.trim())
      throw Error('INVALID_PROVIDER')
    return { provider: options.provider, versions: { provider: id } as Record<string, string> }
  }
  return {
    provider: openAICompatible(options),
    versions: {
      provider: 'openai-compatible@1',
      model: options.model,
      endpoint: digest(options.baseURL),
    },
  }
}

// A token budget is only known once a response ends. This stops one that never does.
const RESPONSE_LIMIT = 1048576
function limited(provider: ModelProvider): ModelProvider {
  return {
    async *generate(input, request) {
      let size = 0
      for await (const event of provider.generate(input, request)) {
        if ('text' in event) size += event.text.length
        if ('fragment' in event) size += event.fragment.length
        if (event.type === 'completed') size = Math.max(size, JSON.stringify(event.reply).length)
        // Every consumer stops at an error, which also closes the provider's stream.
        yield size > RESPONSE_LIMIT
          ? { type: 'error', code: 'output_limit', retryable: false }
          : event
      }
    },
  }
}

function configure(options: AgentOptions) {
  const { onEvent, onBodyEvent, onToolResult } = options
  const timeout = options.extensionTimeoutMs ?? 30000
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647)
    throw Error('INVALID_EXTENSION_TIMEOUT')
  const turnTimeout = options.turnTimeoutMs ?? 999 * 60000
  if (!Number.isSafeInteger(turnTimeout) || turnTimeout < 1 || turnTimeout > 2147483647)
    throw Error('INVALID_TURN_TIMEOUT')
  const budget = options.budget
  if (budget) {
    validateBudget(budget)
    if (
      (budget.steps !== undefined &&
        options.limits?.steps !== undefined &&
        options.limits.steps !== budget.steps) ||
      (budget.tokens !== undefined &&
        options.limits?.tokens !== undefined &&
        options.limits.tokens !== budget.tokens) ||
      (budget.timeMs !== undefined &&
        options.turnTimeoutMs !== undefined &&
        options.turnTimeoutMs !== budget.timeMs)
    )
      throw Error('AMBIGUOUS_BUDGET')
  }
  const effectiveTimeout = budget?.timeMs ?? turnTimeout
  const { provider: model, versions: modelVersions } = bindModel(options)
  const provider = limited(model)
  const { tenant, workspace, principal, session, run } = options.scope ?? {
    tenant: 'local',
    workspace: 'workspace',
    principal: 'user',
    session: crypto.randomUUID(),
    run: crypto.randomUUID(),
  }
  const base = { tenant, workspace, principal, session, run }
  scopeKey(base)
  const managed = 'bodyAccess' in options
  if (
    managed &&
    ('body' in options || 'root' in options || 'tools' in options || 'reviewReads' in options)
  )
    throw Error('AMBIGUOUS_BODY')
  const access = managed ? bindAccess(options.bodyAccess, base) : undefined
  // Old virtual fixtures and service tenants must never inherit host access.
  if ('files' in options || 'env' in options || (!managed && !options.body && tenant !== 'local'))
    throw Error('EXPLICIT_BODY_REQUIRED')
  const baseBody: Body | undefined = managed
    ? access?.body
    : (options.body ??
      (options.grants?.some((name) => (BODY_FILE_TOOLS as readonly string[]).includes(name))
        ? new LocalBody({ scope: base, root: options.root })
        : undefined))
  const reviewSearch = managed || options.reviewReads === true
  const files: Tool[] = [
    {
      name: 'fs.write',
      fields: ['path', 'content'],
      write: true,
      approval: true,
      description: 'Create or replace a text file at a relative path.',
    },
    {
      name: 'fs.read',
      fields: ['path', 'offset', 'limit'],
      optional: ['offset', 'limit'],
      write: false,
      approval: reviewSearch,
      description:
        'Read a text file at a relative path. Optional offset (1-based start line) and limit return a numbered line range with a truncation hint.',
    },
    {
      name: 'fs.edit',
      fields: ['path', 'old', 'new', 'replace_all'],
      optional: ['replace_all'],
      write: true,
      approval: true,
      description:
        'Replace an exact old text with new text in a relative file. Fails without writing when old is missing or ambiguous. Set replace_all to "true" to replace every occurrence.',
    },
    {
      name: 'fs.apply_patch',
      fields: ['patch'],
      write: true,
      approval: true,
      description:
        'Apply a unified diff with one or more hunks to one relative file. Fails atomically without writing on any mismatch.',
    },
    {
      name: 'fs.grep',
      fields: ['pattern', 'path', 'glob', 'regex', 'context', 'maxResults'],
      optional: ['path', 'glob', 'regex', 'context', 'maxResults'],
      write: false,
      approval: reviewSearch,
      description:
        'Search files under a relative path for a literal or regex pattern. Ignores .git and node_modules. Returns path:line: text with optional context lines and truncates at maxResults.',
    },
    {
      name: 'fs.glob',
      fields: ['pattern', 'path', 'maxResults'],
      optional: ['path', 'maxResults'],
      write: false,
      approval: reviewSearch,
      description:
        'List relative files matching a glob pattern under a relative path, ignoring .git and node_modules.',
    },
    {
      name: 'fs.list',
      fields: ['path'],
      optional: ['path'],
      write: false,
      approval: reviewSearch,
      description:
        'List directory entries at a relative path, ignoring .git, node_modules and sensitive names.',
    },
  ]
  if (access)
    files.push({
      name: 'sandbox.exec',
      fields: ['command', 'cwd'],
      optional: ['cwd'],
      write: true,
      approval: true,
      description:
        'Run a terminal command in a fresh /bin/sh in the workspace. Optional cwd sets the relative working directory. Returns combined output and exit status. No interactive input. A command stops after 10 minutes. Long output is shortened in the middle.',
    })
  if (access?.choices) {
    for (const tool of files) {
      tool.fields = ['body', ...tool.fields]
      tool.description = tool.description + ' ' + access.choices
    }
  }
  const bodyId = baseBody ? baseBody.id : 'none'
  if (typeof bodyId !== 'string' || !bodyId.trim()) throw Error('INVALID_BODY')
  const extra = structuredClone(options.tools ?? [])
  for (const tool of extra) {
    if (
      typeof tool.write !== 'boolean' ||
      typeof tool.approval !== 'boolean' ||
      (tool.write && !tool.approval) ||
      (tool.name === 'sandbox.exec' && !tool.write) ||
      files.some((t) => t.name === tool.name) ||
      !Array.isArray(tool.fields) ||
      !tool.fields.every((k) => typeof k === 'string') ||
      (tool.optional !== undefined &&
        (!Array.isArray(tool.optional) ||
          tool.optional.some((k) => typeof k !== 'string' || !tool.fields.includes(k)) ||
          new Set(tool.optional).size !== tool.optional.length))
    )
      throw Error('INVALID_BODY_TOOL')
  }
  const baseCatalog = [...files, ...extra]
  const grants = new Set(options.grants)
  for (const name of access?.grant.capabilities ?? []) grants.add(name)
  function allowed(name: string) {
    return grants.has(name) && (!access || !files.some((t) => t.name === name) || access.active())
  }
  const prompt = structuredClone(options.prompt)
  const baseVersions = {
    ...(prompt ? { prompt: 'system@1:' + digest(prompt) } : {}),
    agent: 'friday@3.1',
    ...modelVersions,
    ...(access
      ? {
          bodyGrant: access.grant.id,
          relationship: access.relationship,
          approval: access.approval,
        }
      : {}),
    runtime: 'memory@1',
    body: bodyId,
    template: 'chat@1',
  }
  const directTools = [...(options.toolProviders ?? [])]
  const directContexts = [...(options.contextProviders ?? [])]
  const extensions = plan(options.plugins ?? [], baseVersions)
  const trusted = new Set(options.instructionProviders)

  // No step or total token cap by default. A host can still pass finite limits.
  const limits = {
    steps: Number.MAX_SAFE_INTEGER,
    tokens: Number.MAX_SAFE_INTEGER,
    context: 65536,
    reserve: 2048,
    retries: 0,
    responseRetries: Number.MAX_SAFE_INTEGER,
    timeoutRetries: 2,
    ...options.limits,
    ...(budget?.steps !== undefined ? { steps: budget.steps } : {}),
    ...(budget?.tokens !== undefined ? { tokens: budget.tokens } : {}),
  }
  if (options.archive && options.previous) throw Error('AMBIGUOUS_HISTORY')
  const configuredImages = attachments(options.images, 'INVALID_IMAGE')
  let turns = recent(limits.context, options.previous)
  const memory =
    options.archive && compactor(options.archive, limits.context, allowed, options.onCompaction)
  if (memory) grants.add(RECALL)
  function start(run: string, images?: ImageAttachment[]) {
    const scope = { ...base, run }
    const versions: Record<string, string> = { ...baseVersions }
    const catalog = [...baseCatalog]
    let body = baseBody
    const tools = [...directTools, ...(memory ? [memory.tools] : [])]
    const contexts = [...directContexts]
    const plugins = registry(timeout)
    let closing: Promise<void> | undefined
    const log = journal(new MemoryStore(), scope)
    if (extensions.length)
      log.subscribe(({ fact: { changes } }) => {
        if (
          changes.status === 'completed' ||
          changes.status === 'failed' ||
          changes.status === 'cancelled'
        )
          closing = plugins.close()
      })
    if (onToolResult) {
      // The journal delivers detached events after commit, including receipt recovery.
      log.subscribe(async ({ fact: { changes } }) => {
        const entry = changes.history?.at(-1)
        if (!entry || changes.status === 'cancelled' || !allowed(entry.action.name)) return
        try {
          if (entry.failed) await onToolResult(entry.action, entry.result, true)
          else await onToolResult(entry.action, entry.result)
        } catch {
          // A display failure cannot invalidate an already committed operation.
        }
      })
    }
    const clock = new AbortController()
    let partial = ''
    let conversation: ReturnType<NonNullable<typeof memory>['begin']> | undefined
    if (memory)
      log.subscribe(({ fact: { changes } }) => {
        const { status } = changes
        if (!conversation || !status || ['queued', 'running', 'paused'].includes(status)) return
        const { history, output, pending } = log.state()
        try {
          if (status === 'completed') conversation.finish(history, output)
          else {
            const cause = status === 'failed' ? output : clock.signal.aborted ? 'turn_timeout' : ''
            conversation.stop(
              history,
              cause ? explainFailure(cause, '') : 'The turn was cancelled.',
              pending?.kind === 'tool' ? pending.action : undefined,
              partial,
            )
          }
        } catch {
          // The outcome is already committed. Only the next turn's history is affected.
        }
      })
    // Clients give up on a silent stream, so this message grows while a summary is written.
    function notice(user: string, signal: AbortSignal) {
      let timer: ReturnType<typeof setInterval> | undefined
      const close = () => clearInterval(timer)
      function say(text: string) {
        try {
          signal.throwIfAborted()
          onEvent?.({ type: 'system', text })
        } catch {
          close()
        }
      }
      function open() {
        if (timer) return
        timer = setInterval(say, 10000, '…')
        say(
          localize(
            user,
            '对话较长，正在压缩较早的内容…',
            'This conversation is long. Condensing older content…',
          ),
        )
      }
      return { open, close }
    }
    let spending = 0
    function condense(input: ChatInput, signal: AbortSignal, announce: () => void): Ask {
      return async (system, user, budget) => {
        const { used, reserved, limits } = log.state()
        // Multi-byte text and hidden reasoning both cost more than the visible note.
        const maxOutput = Math.min(
          Math.max(limits.reserve, budget * 2),
          limits.tokens - used - reserved,
        )
        if (maxOutput < budget) return undefined
        announce()
        options.onModelStart?.()
        let usage = maxOutput
        let text: string | undefined
        try {
          const request: ChatInput = {
            id: input.id + '/compaction',
            purpose: 'compaction',
            system,
            user,
            maxOutput,
            tools: [],
            definitions: [],
            history: [],
            prompt: '',
          }
          for await (const event of provider.generate(request, { signal })) {
            signal.throwIfAborted()
            if (event.type === 'error') break
            if (event.type !== 'completed') continue
            if (Number.isSafeInteger(event.usage) && event.usage >= 0 && event.usage <= maxOutput)
              usage = event.usage
            if (event.reply.kind === 'text') text = event.reply.text.trim() || undefined
            break
          }
        } catch {
          // An unreported cost is charged in full. The caller falls back to an excerpt.
        }
        signal.throwIfAborted()
        log.send('spend:' + ++spending, { type: 'spend', usage })
        options.onCompaction?.({ type: 'usage', usage })
        return text
      }
    }
    let started = false
    let tracker: BudgetTracker | undefined
    const discovery = new AbortController()
    const ports: Omit<AsyncPorts, 'execute' | 'body'> & { body?: Body } = {
      model: options.reasoningEffort
        ? {
            generate: (input, request) =>
              provider.generate({ ...input, reasoningEffort: options.reasoningEffort!() }, request),
          }
        : provider,
      prepareInput:
        budget || memory || contexts.length || extensions.length
          ? async (input, signal) => {
              if (tracker) {
                const reminder = tracker.check(log.state(), input.user)
                if (reminder) {
                  input.system = input.system ? input.system + '\n\n' + reminder : reminder
                  try {
                    onEvent?.({ type: 'system', text: reminder })
                  } catch {
                    // A display observer cannot stop the turn.
                  }
                }
              }
              if (!(memory || contexts.length || extensions.length)) return
              const parts = await collect(input, scope, signal, contexts, trusted, timeout)
              const size = () => JSON.stringify(input.history).length
              const base = input.prompt.length - size()
              const required = parts.filter((p) => p.required)
              const reserved = (images?.length ?? 0) * IMAGE_UNITS
              const space = limits.context - base - input.system!.length - reserved
              // Required fragments come before history. History gives way, never the reverse.
              const room = place(input, required, space)
              if (room === undefined) return 'CONTEXT_LIMIT'
              let summary = ''
              let left: number
              if (conversation) {
                const history = log.state().history
                const { open, close } = notice(input.user, signal)
                const fitted = await conversation
                  .arrange(history, room, condense(input, signal, open))
                  .finally(close)
                if (!fitted) return 'CONTEXT_LIMIT'
                options.onHistory?.({ size: fitted.size, room, allowed: [...grants] })
                input.history = fitted.history
                input.previous = fitted.previous
                summary = fitted.summary
                left = room - fitted.size
                // Offer recall only once there is something to read back.
                if (!fitted.condensed) {
                  input.definitions = input.definitions.filter((t) => t.name !== RECALL)
                  input.tools = input.tools.filter((name) => name !== RECALL)
                }
              } else {
                while (input.history.length && size() > room) input.history.shift()
                if (size() > room) return 'CONTEXT_LIMIT'
                left = room - size()
              }
              input.prompt = input.prompt.slice(0, base) + JSON.stringify(input.history)
              left = place(
                input,
                parts.filter((p) => !p.required),
                left,
              )!
              if (summary) input.context = (input.context ? input.context + '\n' : '') + summary
              if (!conversation) input.previous = recent(left, turns)
            }
          : undefined,
      allowed,
      strategy: (reply) => reply,
      context(state, skills) {
        // Condensed history introduces recall itself. Until then the tool is withheld,
        // so the fixed instructions must not promise it.
        const listed = state.manifest.tools.filter((t) => t.name !== RECALL)
        const system = prompt ? systemPrompt(prompt, listed) : ''
        const context = compileContext(
          {
            ...state,
            limits: {
              ...state.limits,
              // The compactor shortens history later and must first see all of it.
              context: memory
                ? Infinity
                : limits.context - system.length - (images?.length ?? 0) * IMAGE_UNITS,
            },
          },
          skills,
        )
        context.tokens += system.length + (images?.length ?? 0) * IMAGE_UNITS
        const previous = recent(limits.context - context.tokens, turns)
        return { ...context, previous, system, ...(images?.length ? { images } : {}) }
      },

      onModelStart: options.onModelStart,
      onBodyEvent,
      onEvent(event) {
        if (event.type === 'text.delta') partial += event.text
        onEvent?.(event)
      },
    }
    const runtime = asyncCoordinator(log, ports)
    const { approve, deny, events, replay, subscribe, pause, resume, reconcileBody } = runtime
    function cancel() {
      discovery.abort()
      return runtime.cancel()
    }
    let limit: ReturnType<typeof setTimeout> | undefined
    function disarm() {
      clearTimeout(limit)
      limit = undefined
    }
    function arm() {
      limit ??= setTimeout(() => {
        clock.abort()
        cancel()
        try {
          onEvent?.({ type: 'error', code: 'turn_timeout', retryable: false })
        } catch {
          // The turn has already stopped.
        }
      }, effectiveTimeout)
      // An abandoned review must not keep the host from exiting.
      limit.unref()
    }
    log.subscribe(({ fact }) => {
      const { status } = fact.changes
      // An uncertain write ends the turn for the host. Work resumed after it gets a new limit.
      if (status === 'running') arm()
      else if (status && status !== 'paused') disarm()
    })
    function settled<T extends unknown[]>(action: (...args: T) => Promise<State>) {
      return async (...args: T) => {
        let state = await action(...args)
        // Only Body calls may inherit this grant. Plugin approvals stay independent.
        while (access && state.approval && files.some((t) => t.name === state.approval!.name)) {
          const verdict = access.decision(state.approval)
          if (verdict === 'review') break
          const decide = verdict === 'approve' ? approve : deny
          state = await decide('tool-' + state.step, state.approval)
        }
        if (closing) await closing
        return state
      }
    }
    function trace() {
      const calls = runtime.bodyCalls()
      return {
        calls,
        revision: calls.length ? body!.revision : 0,
      }
    }
    return {
      approve: settled(approve),
      reconcileBody: settled(reconcileBody),
      deny: settled(deny),
      cancel,
      /** Aborts when the turn reaches its time limit. Stop waiting for a review then. */
      expired: clock.signal,
      events,
      replay,
      subscribe,
      pause,
      resume: settled(resume),
      revoke: (tool: string) => grants.delete(tool),
      get body() {
        return { id: versions.body!, ...trace() }
      },
      /** @deprecated Use body. */
      get hands() {
        return trace()
      },
      get partial() {
        return partial
      },
      async run(user: string) {
        if (started) throw Error('ALREADY_STARTED')
        started = true
        if (budget)
          tracker = createBudget({
            steps: limits.steps,
            tokens: limits.tokens,
            timeMs: effectiveTimeout,
            thresholds: budget.thresholds ?? DEFAULT_BUDGET_THRESHOLDS,
          })
        arm()
        try {
          if (extensions.length)
            await plugins.open(extensions, scope, discovery.signal, contexts, tools)
          if (discovery.signal.aborted) return log.state()
          for (const [index, c] of contexts.entries()) {
            register(versions, 'context', c)
            if (typeof c.provide !== 'function') throw Error('INVALID_EXTENSION')
            contexts[index] = { name: c.name, version: c.version, provide: c.provide.bind(c) }
          }
          if (tools.length) body = routeTools(baseBody, catalog, versions, tools, timeout)
          if (body) {
            versions.body = body.id
            ports.body = body
          }
          const names: readonly string[] = body
            ? await discoverBody(body, scope, discovery.signal)
            : []
          if (log.state().status === 'cancelled') return log.state()
          const manifest = resolveManifest(
            [],
            catalog.filter((t) => names.includes(t.name)),
            [...grants],
            versions,
          )
          conversation = memory?.begin(user, images)
          runtime.start(user, manifest, limits)
        } catch (error) {
          disarm()
          await plugins.close()
          throw error
        }
        return settled(runtime.drain)()
      },
    }
  }

  return {
    start,
    base,
    configuredImages,
    remember(user: string, assistant: string, images?: ImageAttachment[]) {
      turns = recent(limits.context, [
        ...turns,
        images ? { user, assistant, images } : { user, assistant },
      ])
    },
  }
}

export function createFriday(options: AgentOptions) {
  const { start, base, configuredImages } = configure(options)
  return start(base.run, configuredImages)
}

// Completed turns share one workspace. Each decision loop has its own journal and budget.
export function createFridaySession(options: AgentOptions) {
  const { start, base, remember } = configure(options)
  scopeKey(base)
  let busy = false
  let seq = 0
  /** The signal aborts when the turn reaches its time limit and no longer needs an answer. */
  type Review = (action: Action, signal: AbortSignal) => Promise<boolean>
  type Run = ReturnType<typeof start>
  let pending: { run: Run; images?: ImageAttachment[] } | undefined
  async function finish(
    run: Run,
    state: State,
    review?: Review,
    images?: ImageAttachment[],
    signal?: AbortSignal,
  ) {
    while (state.approval) {
      const action = state.approval
      const reviewSignal = signal ? AbortSignal.any([run.expired, signal]) : run.expired
      try {
        const allow = await unless(reviewSignal, review?.(structuredClone(action), reviewSignal))
        if (reviewSignal.aborted) {
          state = run.replay()
          continue
        }
        state = await (allow === true ? run.approve : run.deny)('tool-' + state.step, action)
      } catch (error) {
        run.cancel()
        throw error
      }
    }
    if (state.status === 'needs_reconciliation') pending = { run, images }
    else if (state.user && state.status === 'completed') remember(state.user, state.output, images)
    else if (state.user) {
      const reason =
        state.status === 'failed'
          ? explainFailure(state.output, '')
          : run.expired.aborted
            ? explainFailure('turn_timeout', '')
            : 'The turn was cancelled.'
      remember(state.user, stoppedAssistant(reason, run.partial, state.history), images)
    }
    return state
  }
  async function exclusive(turn: () => Promise<State>) {
    if (busy) throw Error('BUSY')
    busy = true
    try {
      return await turn()
    } finally {
      busy = false
    }
  }
  return {
    send(user: string, review?: Review, images?: readonly ImageAttachment[], signal?: AbortSignal) {
      return exclusive(async () => {
        if (pending) throw Error('NEEDS_RECONCILIATION')
        const pictures = attachments(images, 'INVALID_IMAGE')
        const run = start(base.run + '/' + ++seq, pictures)
        const abort = () => {
          run.cancel()
        }
        if (signal?.aborted) {
          abort()
          return finish(run, run.replay(), review, pictures, signal)
        }
        signal?.addEventListener('abort', abort, { once: true })
        try {
          return await finish(run, await run.run(user), review, pictures, signal)
        } finally {
          signal?.removeEventListener('abort', abort)
        }
      })
    },
    reconcileBody(review?: Review) {
      return exclusive(async () => {
        if (!pending) throw Error('INVALID_STATE')
        const { run, images } = pending
        const state = await run.reconcileBody()
        pending = undefined
        return finish(run, state, review, images)
      })
    },
  }
}
