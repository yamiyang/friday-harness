import { expect, test } from 'vitest'
import {
  CARD_PATH,
  createClient,
  createHttpServer,
  createRpc,
  createTasks,
  discover,
  httpTransport,
  memoryTasks,
  type AgentCard,
  type Executor,
  type HttpServerOptions,
  type Rpc,
  type Send,
  type StreamResponse,
} from '@friday/a2a'

const origin = 'https://a.example'
const url = origin + '/a2a'
const card: AgentCard = {
  name: 'Friday',
  description: 'Agent',
  version: '1.2',
  supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { streaming: true },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [{ id: 'chat', name: 'Chat', description: 'Talk', tags: ['chat'] }],
}
const answer: Executor = async function* ({ principal, message }) {
  yield { artifact: { artifactId: 'who', parts: [{ text: principal }, ...message.parts] } }
  yield { state: 'TASK_STATE_COMPLETED' }
}
const service = (executor: Executor = answer) =>
  createRpc(createTasks({ executor, store: memoryTasks(), inputModes: ['text/plain'] }))
const serve = (rpc: Rpc = service(), extra: Partial<HttpServerOptions> = {}) =>
  createHttpServer({
    rpc,
    card,
    authenticate: ({ headers }) =>
      headers.get('authorization') === 'Bearer good' ? 'alice' : undefined,
    ...extra,
  })
const headers = { authorization: 'Bearer good' }
const connect = (send: Send, extra = {}) =>
  createClient(httpTransport({ url, send, headers, ...extra }))
const say = (text: string) => ({
  message: { messageId: 'm-' + text, role: 'ROLE_USER' as const, parts: [{ text }] },
})
const post = (body: string | null, extra: Record<string, string> = {}, target = url) =>
  new Request(target, {
    method: 'POST',
    body,
    headers: { ...headers, 'content-type': 'application/json', 'a2a-version': '1.0', ...extra },
  })
const listing = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ListTasks' })
const errorCode = async (response: Response) =>
  ((await response.json()) as { error?: { code: number } }).error?.code
async function collect<T>(events: AsyncIterable<T>) {
  const all = []
  for await (const event of events) all.push(event)
  return all
}
const bytes = (...chunks: (string | Uint8Array)[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks)
        controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
      controller.close()
    },
  })
const eventStream =
  (...chunks: (string | Uint8Array)[]): Send =>
  async () =>
    new Response(bytes(...chunks), { headers: { 'content-type': 'text/event-stream' } })

test('client and server exchange messages and streams over HTTP', async () => {
  const client = connect(serve())
  const { task } = await client.send(say('héllo'))
  expect(task!.artifacts![0]!.parts).toEqual([{ text: 'alice' }, { text: 'héllo' }])
  expect((await client.get(task!.id)).id).toBe(task!.id)
  const events: StreamResponse[] = await collect(client.stream(say('line\nbreak')))
  expect(events.at(-1)!.statusUpdate!.status.state).toBe('TASK_STATE_COMPLETED')
  expect(events[1]!.artifactUpdate!.artifact.parts[1]).toEqual({ text: 'line\nbreak' })
})

test('the card is public, cacheable and discoverable', async () => {
  const response = await serve()(new Request(origin + CARD_PATH))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('application/json')
  expect(response.headers.get('cache-control')).toBe('public, max-age=300')
  expect(response.headers.get('etag')).toBe('"1.2"')
  expect(await response.json()).toEqual(card)
  expect(await discover(origin, { send: serve() })).toEqual({ card, url })
})

test('requests without valid credentials are refused before the body is used', async () => {
  let calls = 0
  const rpc: Rpc = async () => (calls++, '{}')
  const refused = await serve(rpc)(post(listing, { authorization: 'Bearer bad' }))
  expect(refused.status).toBe(401)
  expect(refused.headers.get('www-authenticate')).toBe('Bearer')
  const custom = serve(rpc, { challenge: 'Basic realm="a"' })
  expect((await custom(post(listing, { authorization: '' }))).headers.get('www-authenticate')).toBe(
    'Basic realm="a"',
  )
  expect(calls).toBe(0)
})

test('only bounded JSON posts reach the protocol', async () => {
  const send = serve(service(), { maxBytes: listing.length })
  const wrong = await send(new Request(url, { headers }))
  expect([wrong.status, wrong.headers.get('allow')]).toEqual([405, 'POST'])
  for (const type of ['text/plain', 'application/jsonx'])
    expect((await send(post(listing, { 'content-type': type }))).status).toBe(415)
  expect(
    (await send(post(listing, { 'content-type': 'Application/JSON; charset=utf-8' }))).status,
  ).toBe(200)
  expect((await send(post(listing + ' '))).status).toBe(413)
  const empty = await send(post(null))
  expect(await errorCode(empty)).toBe(-32700)
  const plain = await send(post(listing))
  expect(plain.headers.get('content-type')).toBe('application/json')
  expect(plain.headers.get('cache-control')).toBe('no-store')
})

test('the version is read from the header or the query', async () => {
  const send = serve()
  const code = async (request: Request) => errorCode(await send(request))
  expect(await code(post(listing, { 'a2a-version': '' }))).toBe(-32009)
  expect(await code(post(listing, { 'a2a-version': '' }, url + '?A2A-Version=1.0'))).toBeUndefined()
  expect(await code(post(listing, { 'a2a-version': '0.3' }, url + '?A2A-Version=1.0'))).toBe(-32009)
})

test('a disconnected reader releases the stream and the request signal is forwarded', async () => {
  let released = 0
  let signal: AbortSignal | undefined
  const rpc: Rpc = async (_, caller) => {
    signal = caller.signal
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ done: false, value: '{}' }),
        return: async () => ({ done: true, value: void released++ }),
      }),
    }
  }
  const control = new AbortController()
  const response = await serve(rpc)(new Request(post(listing), { signal: control.signal }))
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  expect(response.headers.get('cache-control')).toBe('no-store')
  const reader = response.body!.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: {}\n\n')
  await reader.cancel()
  expect(released).toBe(1)
  control.abort()
  expect(signal!.aborted).toBe(true)
})

test('the client sends explicit headers and refuses redirects', async () => {
  let seen: Request | undefined
  const control = new AbortController()
  const client = connect((request) => {
    seen = request
    return serve()(request)
  })
  await client.list({}, control.signal)
  expect(seen).toMatchObject({ url, method: 'POST', redirect: 'error' })
  expect(Object.fromEntries(seen!.headers)).toEqual({
    accept: 'application/json, text/event-stream',
    'a2a-version': '1.0',
    'content-type': 'application/json',
    ...headers,
  })
  control.abort()
  expect(seen!.signal.aborted).toBe(true)
})

test('transport failures carry only the status', async () => {
  const client = connect(async () => new Response('secret', { status: 401 }))
  await expect(client.get('t1')).rejects.toThrow(/^HTTP_401$/)
  await expect(connect(async () => new Response(null)).get('t1')).rejects.toMatchObject({
    reason: 'INVALID_AGENT_RESPONSE',
  })
})

test('event streams decode any chunking, line ending, comment and multi-line data', async () => {
  const wire =
    ': hi\r\n\r\nevent: x\rdata: {"a":\ndata:"é"}\r\n\r\nid: 1\n\ndata\n\ndata: 2\n\ndata: lost'
  const encoded = new TextEncoder().encode(wire)
  const expected = ['{"a":\n"é"}', '', '2']
  const read = (send: Send) => collect(httpTransport({ url, send })('{}'))
  expect(await read(eventStream(encoded))).toEqual(expected)
  expect(await read(eventStream(...[...encoded].map((byte) => Uint8Array.of(byte))))).toEqual(
    expected,
  )
})

test('responses above the limit are refused', async () => {
  const read = (send: Send) => collect(httpTransport({ url, send, maxBytes: 10 })('{}'))
  await expect(read(async () => new Response('x'.repeat(11)))).rejects.toThrow('BODY_TOO_LARGE')
  await expect(read(eventStream('data: 12345678'))).rejects.toThrow('BODY_TOO_LARGE')
  await expect(read(eventStream('data: 1234\n', 'data: 5678\n', 'data\n'))).rejects.toThrow(
    'BODY_TOO_LARGE',
  )
  expect(await read(eventStream('data: 1\n\n', 'data: 2\n\n'))).toEqual(['1', '2'])
})

test('leaving an event stream early cancels the connection', async () => {
  let canceled = false
  const body = new ReadableStream({
    pull: (controller) => controller.enqueue(new TextEncoder().encode('data: 1\n\n')),
    cancel: () => void (canceled = true),
  })
  const send: Send = async () =>
    new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
  for await (const event of httpTransport({ url, send })('{}')) {
    expect(event).toBe('1')
    break
  }
  expect(canceled).toBe(true)
})

test('discovery accepts only a supported interface on a web address', async () => {
  const offer =
    (...interfaces: Partial<AgentCard['supportedInterfaces'][number]>[]): Send =>
    async (request) => {
      expect(request).toMatchObject({ url: origin + CARD_PATH, redirect: 'error' })
      const supportedInterfaces = interfaces.map((i) => ({
        ...card.supportedInterfaces[0]!,
        ...i,
      }))
      return Response.json({ ...card, supportedInterfaces })
    }
  const find = (send: Send) => discover(origin, { send })
  const other = { url: 'https://b.example/rpc', tenant: 'team' }
  expect(
    await find(offer({ protocolVersion: '0.3' }, { protocolBinding: 'GRPC' }, other)),
  ).toMatchObject(other)
  for (const bad of [{ protocolVersion: '0.3' }, { url: 'file:///etc/passwd' }, { url: 'nope' }])
    await expect(find(offer(bad))).rejects.toMatchObject({ reason: 'VERSION_NOT_SUPPORTED' })
  await expect(find(async () => new Response('', { status: 404 }))).rejects.toThrow('HTTP_404')
  for (const body of ['{', '{}'])
    await expect(find(async () => new Response(body))).rejects.toMatchObject({
      reason: 'INVALID_AGENT_RESPONSE',
    })
  await expect(
    discover(origin, { send: async () => new Response('x'.repeat(9)), maxBytes: 8 }),
  ).rejects.toThrow('BODY_TOO_LARGE')
  const signal = AbortSignal.abort()
  let aborted: boolean | undefined
  await discover(origin, {
    signal,
    send: (request) => ((aborted = request.signal.aborted), serve()(request)),
  })
  expect(aborted).toBe(true)
})

test('an agent below a path publishes its card below that path', async () => {
  const urls: string[] = []
  const send = async ({ url }: Request) => {
    urls.push(url)
    return new Response(null, { status: 404 })
  }
  for (const base of ['https://a.example', 'https://a.example/', 'https://a.example/a2a/river'])
    await expect(discover(base, { send })).rejects.toThrow('HTTP_404')
  expect(urls).toEqual([
    'https://a.example/.well-known/agent-card.json',
    'https://a.example/.well-known/agent-card.json',
    'https://a.example/a2a/river/.well-known/agent-card.json',
  ])
})
