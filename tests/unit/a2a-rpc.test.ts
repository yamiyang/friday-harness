import { expect, test } from 'vitest'
import {
  createRpc,
  createTasks,
  memoryTasks,
  parseStreamResponse,
  type Executor,
  type Reply,
  type TaskStore,
} from '@friday/a2a'

const answer: Executor = async function* ({ message }) {
  yield { state: 'TASK_STATE_WORKING' }
  yield { artifact: { artifactId: 'reply', parts: message.parts } }
  yield { state: 'TASK_STATE_COMPLETED' }
}
const hold: Executor = async function* ({ signal }) {
  yield { state: 'TASK_STATE_WORKING' }
  await new Promise((resolve) => signal.addEventListener('abort', resolve))
}
function setup(executor: Executor = answer, store: TaskStore = memoryTasks()) {
  const rpc = createRpc(createTasks({ executor, store, inputModes: ['text/plain'] }))
  const raw = (body: string, version: string | undefined = '1.0', principal = 'alice') =>
    rpc(body, { principal, version })
  const call = async (method: string, params?: unknown, principal?: string) =>
    one(await raw(JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }), '1.0', principal))
  return { rpc, raw, call }
}
function one(reply: Reply) {
  expect(typeof reply).toBe('string')
  return JSON.parse(reply as string)
}
async function all(reply: Reply) {
  expect(typeof reply).toBe('object')
  const events = []
  for await (const event of reply as AsyncIterable<string>) events.push(JSON.parse(event))
  return events
}
const message = (text: string, messageId = 'm-' + text) => ({
  message: { messageId, role: 'ROLE_USER', parts: [{ text }] },
})
const request = (method: string, params?: unknown, id: unknown = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method, params })
const failure = (code: number, reason: string, metadata?: object) => ({
  code,
  message: expect.any(String),
  data: [
    {
      '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
      reason,
      domain: 'a2a-protocol.org',
      ...(metadata && { metadata }),
    },
  ],
})

test('send, get, list and cancel use the 1.0 method names and result shapes', async () => {
  const { call } = setup()
  const sent = await call('SendMessage', message('hi'))
  expect(sent).toMatchObject({ jsonrpc: '2.0', id: 7 })
  expect(Object.keys(sent.result)).toEqual(['task'])
  const { task } = sent.result
  expect(task.artifacts).toEqual([{ artifactId: 'reply', parts: [{ text: 'hi' }] }])
  expect((await call('GetTask', { id: task.id })).result).toEqual(task)
  const short = await call('GetTask', { id: task.id, historyLength: 0 })
  expect(short.result).not.toHaveProperty('history')
  expect((await call('ListTasks')).result).toMatchObject({
    tasks: [{ id: task.id }],
    nextPageToken: '',
    pageSize: 50,
    totalSize: 1,
  })
  const held = setup(hold)
  const params = { ...message('hi'), configuration: { returnImmediately: true } }
  const { id } = (await held.call('SendMessage', params)).result.task
  expect((await held.call('CancelTask', { id })).result.status.state).toBe('TASK_STATE_CANCELED')
})

test('streams wrap every event in the envelope of their own request', async () => {
  const { raw } = setup()
  const events = await all(await raw(request('SendStreamingMessage', message('hi'), 'req')))
  for (const event of events) expect(event).toMatchObject({ jsonrpc: '2.0', id: 'req' })
  const results = events.map((event) => parseStreamResponse(event.result, 'result'))
  expect(results.map((result) => Object.keys(result)[0])).toEqual([
    'task',
    'statusUpdate',
    'artifactUpdate',
    'statusUpdate',
  ])
})

test('a subscriber follows a running task and may leave without stopping it', async () => {
  const { raw, call } = setup(hold)
  const params = { ...message('hi'), configuration: { returnImmediately: true } }
  const { id } = (await call('SendMessage', params)).result.task
  const left = (await raw(request('SubscribeToTask', { id }))) as AsyncIterable<string>
  for await (const event of left) {
    expect(JSON.parse(event).result.task.id).toBe(id)
    break
  }
  const watching = all(await raw(request('SubscribeToTask', { id })))
  expect((await call('CancelTask', { id })).result.status.state).toBe('TASK_STATE_CANCELED')
  expect((await watching).at(-1).result.statusUpdate.status.state).toBe('TASK_STATE_CANCELED')
})

test('an aborted call stops waiting for the task', async () => {
  const { rpc } = setup(hold)
  const control = new AbortController()
  const body = request('SendMessage', message('hi'))
  const pending = rpc(body, { principal: 'alice', version: '1.0', signal: control.signal })
  await new Promise((resolve) => setImmediate(resolve))
  control.abort(Error('GONE'))
  expect(one(await pending).error).toEqual(failure(-32603, 'INTERNAL_ERROR'))
})

test('invalid envelopes are refused and only a valid ID is echoed', async () => {
  const { raw } = setup()
  expect(one(await raw('{'))).toEqual({
    jsonrpc: '2.0',
    id: null,
    error: failure(-32700, 'PARSE_ERROR'),
  })
  const base = { jsonrpc: '2.0', id: 1, method: 'ListTasks' }
  for (const [body, id] of [
    [[base], null],
    [null, null],
    ['ListTasks', null],
    [{ ...base, jsonrpc: '1.0' }, 1],
    [{ ...base, method: 1 }, 1],
    [{ ...base, id: undefined }, null],
    [{ ...base, id: null }, null],
    [{ ...base, id: 1.5 }, null],
    [{ ...base, id: { a: 1 } }, null],
  ])
    expect(one(await raw(JSON.stringify(body)))).toEqual({
      jsonrpc: '2.0',
      id,
      error: failure(-32600, 'INVALID_REQUEST'),
    })
})

test('a missing or different protocol version is refused before any work', async () => {
  const { raw, rpc, call } = setup()
  const body = request('SendMessage', message('hi'))
  for (const version of ['', '0.3', '2.0'])
    expect(one(await raw(body, version)).error).toEqual(
      failure(-32009, 'VERSION_NOT_SUPPORTED', { supported: '1.0' }),
    )
  expect(one(await rpc(body, { principal: 'alice' })).error.code).toBe(-32009)
  expect((await call('ListTasks')).result.totalSize).toBe(0)
})

test('unknown and optional methods return their own errors', async () => {
  const { call } = setup()
  for (const method of ['message/send', 'toString', '__proto__', 'constructor'])
    expect((await call(method)).error).toEqual(failure(-32601, 'METHOD_NOT_FOUND'))
  for (const method of [
    'CreateTaskPushNotificationConfig',
    'GetTaskPushNotificationConfig',
    'ListTaskPushNotificationConfigs',
    'DeleteTaskPushNotificationConfig',
  ])
    expect((await call(method, {})).error).toEqual(
      failure(-32003, 'PUSH_NOTIFICATION_NOT_SUPPORTED'),
    )
  expect((await call('GetExtendedAgentCard')).error).toEqual(
    failure(-32004, 'UNSUPPORTED_OPERATION'),
  )
})

test('invalid parameters name the field and never echo its value', async () => {
  const { raw, call } = setup()
  const bad = await call('GetTask', { id: { secret: 'x' } })
  expect(bad.error).toEqual(failure(-32602, 'INVALID_PARAMS', { field: 'params.id' }))
  expect(JSON.stringify(bad)).not.toContain('secret')
  expect((await call('SendMessage', [])).error.data[0].metadata).toEqual({ field: 'params' })
  expect(one(await raw(request('SendStreamingMessage', {}))).error.code).toBe(-32602)
})

test('service errors keep their code and foreign tasks stay hidden', async () => {
  const { raw, call } = setup()
  const { id } = (await call('SendMessage', message('hi'))).result.task
  const hidden = failure(-32001, 'TASK_NOT_FOUND', { taskId: id })
  expect((await call('GetTask', { id }, 'mallory')).error).toEqual(hidden)
  expect((await call('CancelTask', { id })).error.code).toBe(-32002)
  expect(one(await raw(request('SubscribeToTask', { id }))).error.code).toBe(-32004)
})

test('unexpected errors are hidden before and during a stream', async () => {
  const store = memoryTasks()
  let saves = 0
  const { raw, call } = setup(answer, {
    ...store,
    load() {
      throw Error('secret path')
    },
    save(principal, task) {
      if (saves++) throw Error('secret path')
      return store.save(principal, task)
    },
  })
  const hidden = failure(-32603, 'INTERNAL_ERROR')
  expect((await call('GetTask', { id: 'x' })).error).toEqual(hidden)
  const events = await all(await raw(request('SendStreamingMessage', message('hi'))))
  expect(events.at(-1)).toEqual({ jsonrpc: '2.0', id: 1, error: hidden })
  expect(JSON.stringify(events)).not.toContain('secret')
})

test('leaving before the first event still releases the task listener', async () => {
  let released = 0
  const events = {
    next: async () => ({ done: true as const, value: undefined }),
    return: async () => ({ done: true as const, value: void released++ }),
    [Symbol.asyncIterator]: () => events,
  }
  const service = createTasks({ executor: answer, store: memoryTasks(), inputModes: [] })
  const rpc = createRpc({ ...service, stream: async () => events })
  const body = request('SendStreamingMessage', message('hi'))
  const reply = await rpc(body, { principal: 'alice', version: '1.0' })
  const iterator = (reply as AsyncIterable<string>)[Symbol.asyncIterator]()
  expect(await iterator.return!()).toEqual({ done: true, value: undefined })
  expect(released).toBe(1)
})

test('a direct reply can project a completed task without losing its replay receipt', async () => {
  const store = memoryTasks()
  const service = createTasks({
    store,
    inputModes: ['text/plain'],
    executor: async function* () {
      yield { state: 'TASK_STATE_COMPLETED', parts: [{ text: 'hello' }] }
    },
  })
  const rpc = createRpc(service, {
    direct: (req) => req.message.messageId.startsWith('tck-message-response'),
  })
  const send = async (id: string) =>
    one(
      await rpc(request('SendMessage', message('TCK artifact test', id)), {
        principal: 'peer',
        version: '1.0',
      }),
    ).result
  const first = await send('tck-message-response-123')
  expect(first.message).toMatchObject({ role: 'ROLE_AGENT', parts: [{ text: 'hello' }] })
  expect(first.message).not.toHaveProperty('taskId')
  expect(await send('tck-message-response-123')).toEqual(first)
  expect(await store.list('peer')).toHaveLength(1)
  expect(await send('normal')).toHaveProperty('task')
  const fallback = createRpc(createTasks({ store, executor: answer, inputModes: ['text/plain'] }), {
    direct: () => true,
  })
  expect(
    one(
      await fallback(request('SendMessage', message('other')), {
        principal: 'peer',
        version: '1.0',
      }),
    ).result,
  ).toHaveProperty('task')
})

test('GetTask accepts the TCK proto field spelling and rejects conflicting aliases', async () => {
  const { call } = setup()
  const id = (await call('SendMessage', message('history'))).result.task.id
  expect((await call('GetTask', { id, history_length: 0 })).result).not.toHaveProperty('history')
  expect((await call('GetTask', { id, history_length: 1 })).result.history).toHaveLength(1)
  expect((await call('GetTask', { id, history_length: -1 })).error.code).toBe(-32602)
  expect((await call('GetTask', { id, history_length: 0, historyLength: 1 })).error.code).toBe(
    -32602,
  )
})
