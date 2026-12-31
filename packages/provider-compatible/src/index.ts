import type { ChatInput, ModelProvider, ModelEvent } from '@friday/protocol'

export interface CompatibleOptions {
  baseURL: string
  apiKey: string
  model: string
  timeoutMs?: number
  stream?: boolean
  /** Allow an explicit stop on plain text when a compatible gateway omits [DONE]. */
  allowTextStop?: boolean
  tokenParameter?: 'max_tokens' | 'max_completion_tokens'
  allowInsecureHTTP?: boolean
  transport?: typeof fetch
}

function endpoint({ baseURL, apiKey, model, allowInsecureHTTP }: CompatibleOptions) {
  let url: URL
  try {
    url = new URL(baseURL)
  } catch {
    throw Error('INVALID_CONFIG')
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && (loopback || allowInsecureHTTP === true))
  )
    throw Error('INVALID_CONFIG')
  if (
    url.username ||
    url.password ||
    /[?#]/.test(url.href) ||
    typeof model !== 'string' ||
    !model.trim() ||
    typeof apiKey !== 'string' ||
    !/^[!-~]+$/.test(apiKey)
  )
    throw Error('INVALID_CONFIG')
  return url.href.replace(/\/+$/, '') + '/chat/completions'
}

type FunctionCall = {
  index?: number
  id?: string
  type?: string
  function: { name?: string; arguments?: string }
}
type Message = {
  content?: string | null
  reasoning_content?: unknown
  reasoning?: unknown
  tool_calls?: FunctionCall[]
}
const alias = (name: string) => name.replaceAll('.', '_')
function catalog(input: ChatInput) {
  const names = new Map<string, string>()
  const tools = input.definitions.map((t) => {
    const name = alias(t.name)
    names.set(name, t.name)
    const properties = Object.fromEntries(t.fields.map((k) => [k, { type: 'string' }]))
    return {
      type: 'function',
      function: {
        name,
        description:
          t.name === 'sandbox.exec'
            ? 'Run a terminal command in a fresh /bin/sh in the workspace. Returns combined output and exit status. No interactive input.'
            : (t.description ?? 'Friday tool: ' + t.name),
        parameters: { type: 'object', properties, required: t.fields, additionalProperties: false },
      },
    }
  })
  return { tools, names }
}
function messages(input: ChatInput) {
  const result: object[] = []
  if (input.system) result.push({ role: 'system', content: input.system })
  for (const turn of input.previous ?? [])
    result.push(
      { role: 'user', content: turn.user },
      { role: 'assistant', content: turn.assistant },
    )
  if (input.context) result.push({ role: 'user', content: input.context })
  result.push({ role: 'user', content: input.user })
  for (const { action, result: content } of input.history) {
    const id = action.providerCallId
    const fn = { name: alias(action.name), arguments: JSON.stringify(action.args) }
    result.push(
      { role: 'assistant', content: null, tool_calls: [{ type: 'function', id, function: fn }] },
      { role: 'tool', tool_call_id: id, content },
    )
  }
  return result
}
type Choice = { delta?: Message; message?: Message; finish_reason: string | null }
type Frame = { choices: Choice[]; usage?: { prompt_tokens: number; completion_tokens: number } }

// Some wrappers resolve cancellation only once their upstream socket closes.
// Start cleanup immediately, without blocking a terminal result on that socket.
function release(stream: { cancel(): Promise<void> }) {
  void stream.cancel().catch(() => {})
}

// An injected transport can ignore the signal, even before headers arrive.
function headers(task: Promise<Response>, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    task
      .then((response) => {
        if (signal.aborted && response.body) release(response.body)
        resolve(response)
      }, reject)
      .finally(() => signal.removeEventListener('abort', abort))
  })
}

async function* frames(
  response: Response,
  signal: AbortSignal,
  allowTextStop: boolean,
  textStopped: () => boolean,
): AsyncGenerator<Frame> {
  if (!response.body) throw Error()
  const sse = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  // Decode bytes before splitting records. A network read can end inside a UTF-8 character.
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => release(reader)
  signal.addEventListener('abort', cancel, { once: true })
  let grace: ReturnType<typeof setTimeout> | undefined
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      buffer += decoder.decode(value, { stream: !done })
      if (!sse) {
        if (!done) continue
        yield JSON.parse(buffer) as Frame
        return
      }
      if (done) {
        if (allowTextStop && textStopped() && /^(?:data:[ \t]*\[DONE\])?\s*$/.test(buffer)) return
        throw Error()
      }
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop()!
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((s) => s.startsWith('data:'))
          .map((s) => s.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        if (data.trim() === '[DONE]') return
        yield JSON.parse(data) as Frame
      }
      // A few proxies write the full sentinel line without the second newline.
      if (textStopped() && /^data:[ \t]*\[DONE\][ \t]*\r?\n$/.test(buffer)) return
      // Give the optional usage event a chance to arrive. A tool request must
      // always receive an explicit terminator, even in compatibility mode.
      if (allowTextStop && !grace && textStopped()) grace = setTimeout(cancel, 1000)
    }
  } finally {
    clearTimeout(grace)
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

function validTokens(n: number) {
  return Number.isSafeInteger(n) && n >= 0
}
function fault(code: string, retryable = false): ModelEvent {
  return { type: 'error', code, retryable }
}
export function openAICompatible(options: CompatibleOptions): ModelProvider {
  const url = endpoint(options)
  const {
    apiKey,
    model,
    transport = fetch,
    stream = false,
    allowTextStop = false,
    tokenParameter = 'max_completion_tokens',
    timeoutMs = 60000,
  } = options
  if (
    typeof stream !== 'boolean' ||
    typeof allowTextStop !== 'boolean' ||
    !['max_completion_tokens', 'max_tokens'].includes(tokenParameter)
  )
    throw Error('INVALID_CONFIG')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
    throw Error('INVALID_CONFIG')
  let acceptsEffort = true
  async function* generate(
    input: ChatInput,
    { signal }: { signal: AbortSignal },
  ): AsyncGenerator<ModelEvent> {
    const { tools, names } = catalog(input)
    if (
      names.size !== tools.length ||
      tools.some((t) => !/^[-a-zA-Z0-9_]{1,64}$/.test(t.function.name))
    ) {
      yield fault('invalid_tools')
      return
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    let received = false
    try {
      deadline.throwIfAborted()
      const send = (effort?: ChatInput['reasoningEffort']) =>
        headers(
          transport(url, {
            method: 'POST',
            redirect: 'error',
            signal: deadline,
            headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              reasoning_effort: effort,
              stream,
              ...(stream ? { stream_options: { include_usage: true } } : {}),
              [tokenParameter]: input.maxOutput,
              messages: messages(input),
              ...(tools.length ? { tools, parallel_tool_calls: false } : {}),
            }),
          }),
          deadline,
        )
      const effort = acceptsEffort ? input.reasoningEffort : undefined
      let response = await send(effort)
      received = true
      deadline.throwIfAborted()
      // Retry only an explicit parameter rejection before inference. Both requests share one deadline.
      if (effort && (response.status === 400 || response.status === 422)) {
        const reason = await response.text()
        if (
          !/reasoning_effort/i.test(reason) ||
          !/unsupported|not supported|does not support|unknown parameter|unrecognized|not permitted|not allowed|extra_forbidden/i.test(
            reason,
          )
        ) {
          yield fault('http_' + response.status)
          return
        }
        deadline.throwIfAborted()
        acceptsEffort = false
        response = await send()
      }
      if (!response.ok) {
        const status = response.status
        if (response.body) release(response.body)
        yield fault('http_' + status, status === 408 || status === 429 || status >= 500)
        return
      }
      let id = '',
        name = '',
        args = '',
        hasCall = false
      let text = '',
        finish: string | null = null
      let output = input.maxOutput,
        promptTokens: number | undefined
      const textStopped = () => finish === 'stop' && !!text && !hasCall
      for await (const frame of frames(response, deadline, allowTextStop, textStopped)) {
        deadline.throwIfAborted()
        const { choices, usage } = frame
        if (!Array.isArray(choices)) throw Error()
        if (usage) {
          if (!validTokens(usage.completion_tokens) || !validTokens(usage.prompt_tokens))
            throw Error()
          output = usage.completion_tokens
          promptTokens = usage.prompt_tokens
        }
        if (choices.length === 0 && usage) continue
        if (choices.length !== 1 || finish) throw Error()
        const choice = choices[0]!
        if (choice.finish_reason && !['stop', 'tool_calls'].includes(choice.finish_reason))
          throw Error()
        const message = choice.delta ?? choice.message
        if (message == null && allowTextStop && choice.finish_reason === 'stop') {
          finish = 'stop'
          continue
        }
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error()
        if (message.tool_calls != null && !Array.isArray(message.tool_calls)) throw Error()
        // These optional provider fields are display-only. Never assemble them into a reply.
        const reasoning =
          typeof message.reasoning_content === 'string' && message.reasoning_content
            ? message.reasoning_content
            : message.reasoning
        if (typeof reasoning === 'string' && reasoning) {
          yield { type: 'reasoning.delta', text: reasoning }
          deadline.throwIfAborted()
        }
        if (message.tool_calls?.length) {
          if (message.tool_calls.length !== 1) throw Error()
          const call = message.tool_calls[0]!
          if ((call.index ?? 0) !== 0 || (call.type ?? 'function') !== 'function') throw Error()
          for (const value of [call.id, call.function.name, call.function.arguments]) {
            if (value != null && typeof value !== 'string') throw Error()
          }
          hasCall = true
          id += call.id ?? ''
          name += call.function.name ?? ''
          const fragment = call.function.arguments ?? ''
          args += fragment
          yield { type: 'tool.delta', fragment }
        }
        const part = message.content
        if (part != null) {
          if (typeof part !== 'string') throw Error()
          text += part
          yield { type: 'text.delta', text: part }
        }
        finish = choice.finish_reason
      }
      deadline.throwIfAborted()
      if (finish === 'tool_calls') {
        const local = names.get(name)
        if (!local || !id) throw Error()
        const parsed: unknown = JSON.parse(args)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
        if (promptTokens !== undefined) yield { type: 'usage', input: promptTokens, output }
        yield {
          type: 'completed',
          reply: {
            kind: 'tool',
            action: { name: local, providerCallId: id, args: parsed as Record<string, string> },
          },
          usage: output,
        }
        return
      }
      if (finish !== 'stop' || !text || hasCall) throw Error()
      if (promptTokens !== undefined) yield { type: 'usage', input: promptTokens, output }
      yield { type: 'completed', reply: { kind: 'text', text }, usage: output }
    } catch {
      if (deadline.aborted)
        yield fault(deadline.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled')
      else yield received ? fault('invalid_response') : fault('transport_error', true)
    }
  }
  return { generate }
}
