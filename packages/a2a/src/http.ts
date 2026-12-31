import type { Transport } from './client.js'
import { A2AError } from './errors.js'
import { parseAgentCard, PROTOCOL_VERSION, type AgentCard } from './model.js'
import type { Rpc } from './rpc.js'
import { decodeEvents, encodeEvent } from './sse.js'

export const CARD_PATH = '/.well-known/agent-card.json'
const MAX_BYTES = 4 * 1024 * 1024

export interface HttpServerOptions {
  rpc: Rpc
  card: AgentCard
  /** Return the verified peer, or undefined to refuse the request. */
  authenticate(request: Request): string | undefined | Promise<string | undefined>
  /** The WWW-Authenticate value for refused requests. */
  challenge?: string
  maxBytes?: number
}
/** The host supplies network access, so it also owns proxy and private address rules. */
export type Send = (request: Request) => Promise<Response>
export interface HttpClientOptions {
  url: string
  send: Send
  headers?: Record<string, string>
  maxBytes?: number
}

const mediaType = (headers: Headers) =>
  headers.get('content-type')?.split(';', 1)[0]!.trim().toLowerCase()

/** Return undefined when the body is too large. */
async function read({ body }: Request | Response, maxBytes: number) {
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for await (const chunk of body ?? []) {
    size += chunk.length
    if (size > maxBytes) return undefined
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}
async function receive(response: Response, maxBytes: number) {
  const text = await read(response, maxBytes)
  if (text === undefined) throw Error('BODY_TOO_LARGE')
  return text
}
function accepted(response: Response) {
  if (!response.ok) throw Error('HTTP_' + response.status)
  return response
}

function eventBody(events: AsyncIterable<string>) {
  const iterator = events[Symbol.asyncIterator]()
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await iterator.next()
      if (done) controller.close()
      else controller.enqueue(encoder.encode(encodeEvent(value)))
    },
    async cancel() {
      await iterator.return!()
    },
  })
}

export function createHttpServer({
  rpc,
  card,
  authenticate,
  challenge = 'Bearer',
  maxBytes = MAX_BYTES,
}: HttpServerOptions): Send {
  const refuse = (status: number, headers?: Record<string, string>) =>
    new Response(null, { status, headers })
  return async (request) => {
    const { headers, method, signal } = request
    const { pathname, searchParams } = new URL(request.url)
    if (method === 'GET' && pathname === CARD_PATH)
      return Response.json(card, {
        headers: {
          'cache-control': 'public, max-age=300',
          etag: '"' + encodeURIComponent(card.version) + '"',
        },
      })
    if (method !== 'POST') return refuse(405, { allow: 'POST' })
    const principal = await authenticate(request)
    if (!principal) return refuse(401, { 'www-authenticate': challenge })
    if (mediaType(headers) !== 'application/json') return refuse(415)
    const body = await read(request, maxBytes)
    if (body === undefined) return refuse(413)
    const version = headers.get('a2a-version') || searchParams.get('A2A-Version') || undefined
    const reply = await rpc(body, { principal, version, signal })
    const single = typeof reply === 'string'
    return new Response(single ? reply : eventBody(reply), {
      headers: {
        'content-type': single ? 'application/json' : 'text/event-stream',
        'cache-control': 'no-store',
      },
    })
  }
}

export function httpTransport({
  url,
  send,
  headers,
  maxBytes = MAX_BYTES,
}: HttpClientOptions): Transport {
  return async function* (body, signal) {
    const request = new Request(url, {
      method: 'POST',
      body,
      signal,
      // A redirect could carry the credentials to another host.
      redirect: 'error',
      headers: {
        ...headers,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'a2a-version': PROTOCOL_VERSION,
      },
    })
    const response = accepted(await send(request))
    if (mediaType(response.headers) === 'text/event-stream')
      yield* decodeEvents(response.body!, maxBytes)
    else yield await receive(response, maxBytes)
  }
}

/** Read the public card and select the interface this library can call. */
export async function discover(
  origin: string,
  { send, maxBytes = MAX_BYTES, signal }: { send: Send; maxBytes?: number; signal?: AbortSignal },
): Promise<{ card: AgentCard; url: string; tenant?: string }> {
  // One host may serve several agents, each below its own path.
  const base = new URL(origin)
  base.pathname = base.pathname.replace(/\/$/, '') + CARD_PATH
  const request = new Request(base, { redirect: 'error', signal })
  const text = await receive(accepted(await send(request)), maxBytes)
  let card: AgentCard
  try {
    card = parseAgentCard(JSON.parse(text), 'card')
  } catch {
    throw new A2AError('INVALID_AGENT_RESPONSE')
  }
  const match = card.supportedInterfaces.find(
    ({ url, protocolBinding, protocolVersion }) =>
      protocolBinding === 'JSONRPC' &&
      protocolVersion === PROTOCOL_VERSION &&
      /^https?:\/\//i.test(url),
  )
  if (!match) throw new A2AError('VERSION_NOT_SUPPORTED', { supported: PROTOCOL_VERSION })
  return { card, url: match.url, ...(match.tenant && { tenant: match.tenant }) }
}
