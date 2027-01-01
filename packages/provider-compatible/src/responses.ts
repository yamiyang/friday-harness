import type {
  ChatInput,
  ImageAttachment,
  ModelEvent,
  ModelProvider,
  Reply,
} from '@friday/protocol'
import { fault, frames, headers, release, validTokens } from './http.js'
import { dataUrl, placeholder } from './images.js'

export interface ChatGPTOptions {
  model: string
  accessToken(signal: AbortSignal): Promise<string>
  transport?: typeof fetch
  timeoutMs?: number
  /** Send image attachments as input_image parts. When false, use a text placeholder. Defaults to true. */
  vision?: boolean
}

type Output = {
  type: string
  name: string
  call_id: string
  arguments: string
  content: { type: string; text: string }[]
}

type ResponseFrame = {
  type: string
  delta: string
  response: {
    output: Output[]
    usage: { input_tokens: number; output_tokens: number }
    error?: { code?: string }
  }
}

const namespace = 'friday'
const alias = (name: string) => name.replaceAll('.', '_')
function userContent(text: string, images: readonly ImageAttachment[] | undefined, vision: boolean) {
  if (!images?.length) return text
  if (!vision) return placeholder(text, images)
  return [
    { type: 'input_text', text },
    ...images.map((image) => ({ type: 'input_image', image_url: dataUrl(image) })),
  ]
}
function request(input: ChatInput, model: string, vision: boolean) {
  const history: object[] = []
  for (const turn of input.previous ?? [])
    history.push(
      { role: 'user', content: userContent(turn.user, turn.images, vision) },
      { role: 'assistant', content: turn.assistant },
    )
  if (input.context) history.push({ role: 'user', content: input.context })
  history.push({ role: 'user', content: userContent(input.user, input.images, vision) })
  for (const { action, result } of input.history) {
    history.push(
      {
        type: 'function_call',
        name: alias(action.name),
        namespace,
        arguments: JSON.stringify(action.args),
        call_id: action.providerCallId,
      },
      { type: 'function_call_output', call_id: action.providerCallId, output: result },
    )
  }
  const tools = input.definitions.map(({ name, fields, description }) => ({
    type: 'function',
    name: alias(name),
    description: description ?? name,
    strict: true,
    parameters: {
      type: 'object',
      properties: Object.fromEntries(fields.map((key) => [key, { type: 'string' }])),
      required: fields,
      additionalProperties: false,
    },
  }))
  if (
    new Set(tools.map((tool) => tool.name)).size !== tools.length ||
    tools.some(({ name }) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name))
  )
    throw Error('INVALID_TOOLS')
  return {
    model,
    stream: true,
    store: false,
    instructions: input.system,
    input: history,
    ...(input.reasoningEffort && { reasoning: { effort: input.reasoningEffort } }),
    ...(tools.length && {
      tools: [{ type: 'namespace', name: namespace, description: 'Friday tools', tools }],
      parallel_tool_calls: false,
    }),
  }
}

function finish(input: ChatInput, output: Output[]): Reply {
  const calls = output.filter(({ type }) => type === 'function_call')
  if (!calls.length) {
    const text = output
      .filter(({ type }) => type === 'message')
      .flatMap(({ content }) => content.filter(({ type }) => type === 'output_text'))
      .map((part) => part.text)
      .join('')
    if (!text) throw Error('EMPTY_RESPONSE')
    return { kind: 'text', text }
  }
  if (calls.length !== 1) throw Error('MULTIPLE_CALLS')
  const call = calls[0]!
  if (!call.call_id) throw Error('MISSING_CALL_ID')
  const tool = input.definitions.find(({ name }) => alias(name) === call.name)
  if (!tool)
    return {
      kind: 'tool',
      action: {
        name: call.name,
        providerCallId: call.call_id,
        args: {} as Record<string, string>,
      },
    }
  let args: unknown
  try {
    args = JSON.parse(call.arguments)
  } catch {
    args = null
  }
  if (!args || typeof args !== 'object' || Array.isArray(args))
    return {
      kind: 'tool',
      action: {
        name: tool.name,
        providerCallId: call.call_id,
        args: {} as Record<string, string>,
        invalid: true,
      },
    }
  return {
    kind: 'tool',
    action: {
      name: tool.name,
      providerCallId: call.call_id,
      args: args as Record<string, string>,
    },
  }
}

/** Stateless Responses transport for an explicitly authorized ChatGPT plan. */
export function openAIChatGPT({
  model,
  accessToken,
  transport = fetch,
  timeoutMs = 60000,
  vision = true,
}: ChatGPTOptions): ModelProvider {
  if (
    !model.trim() ||
    typeof vision !== 'boolean' ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw Error('INVALID_CONFIG')
  return {
    async *generate(input, { signal }): AsyncGenerator<ModelEvent> {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      let received = false
      try {
        deadline.throwIfAborted()
        const body = request(input, model, vision)
        const token = await accessToken(deadline)
        deadline.throwIfAborted()
        const response = await headers(
          transport('https://api.openai.com/v1/responses', {
            method: 'POST',
            redirect: 'error',
            signal: deadline,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
          deadline,
        )
        received = true
        if (!response.ok) {
          if (response.body) release(response.body)
          yield fault(
            'http_' + response.status,
            response.status === 408 || response.status === 504,
          )
          return
        }
        for await (const frame of frames<ResponseFrame>(response, deadline, false, () => false)) {
          if (frame.type === 'response.output_text.delta' && typeof frame.delta === 'string')
            yield { type: 'text.delta', text: frame.delta }
          if (
            frame.type === 'response.function_call_arguments.delta' &&
            typeof frame.delta === 'string'
          )
            yield { type: 'tool.delta', fragment: frame.delta }
          if (frame.type === 'response.failed') {
            const code = frame.response.error?.code
            const limited =
              code === 'subscription_sharing_usage_limit_exceeded' ||
              code === 'subscription_sharing_usage_unavailable'
            yield fault(limited ? 'http_429' : 'invalid_response', !limited)
            return
          }
          if (frame.type === 'response.incomplete') {
            yield fault('output_limit')
            return
          }
          if (frame.type !== 'response.completed') continue
          const { usage, output } = frame.response
          if (!validTokens(usage.input_tokens) || !validTokens(usage.output_tokens))
            throw Error('INVALID_USAGE')
          yield { type: 'usage', input: usage.input_tokens, output: usage.output_tokens }
          if (usage.output_tokens > input.maxOutput) {
            yield fault('output_limit')
            return
          }
          yield { type: 'completed', reply: finish(input, output), usage: usage.output_tokens }
          return
        }
        yield fault('invalid_response', true)
      } catch {
        if (deadline.aborted) {
          const timedOut = deadline.reason?.name === 'TimeoutError'
          yield fault(timedOut ? 'timeout' : 'cancelled', timedOut)
        } else yield fault(received ? 'invalid_response' : 'transport_error', true)
      }
    },
  }
}
