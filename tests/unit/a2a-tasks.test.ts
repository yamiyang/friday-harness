import { expect, test } from 'vitest'
import {
  createTasks,
  memoryTasks,
  type Executor,
  type Message,
  type SendRequest,
  type StreamResponse,
  type Update,
} from '@friday/a2a'

const done: Update = { state: 'TASK_STATE_COMPLETED' }
const working: Update = { state: 'TASK_STATE_WORKING' }
const ask: Update = { state: 'TASK_STATE_INPUT_REQUIRED', parts: [{ text: 'Which one?' }] }
const chunk = (text: string, append?: boolean, lastChunk?: boolean): Update => ({
  artifact: { artifactId: 'reply', parts: [{ text }] },
  ...(append && { append }),
  ...(lastChunk && { lastChunk }),
})
let sequence = 0
function say(text: string, extra: Partial<Message> = {}): SendRequest {
  const messageId = 'm' + ++sequence
  return { message: { messageId, role: 'ROLE_USER', parts: [{ text }], ...extra } }
}
const later = (request: SendRequest): SendRequest => ({
  ...request,
  configuration: { returnImmediately: true },
})
function setup(executor: Executor) {
  let clock = Date.UTC(2026, 0, 1)
  let ids = 0
  const store = memoryTasks()
  const service = createTasks({
    executor,
    store,
    inputModes: ['text/plain'],
    now: () => (clock += 1000),
    id: () => 'id-' + ++ids,
  })
  return { service, store }
}
const script = (...updates: Update[]): Executor =>
  async function* () {
    yield* updates
  }
// Each step waits for the test, so races are explicit instead of timed.
function manual() {
  const queue: (Update | Error | 'end')[] = []
  let wake = () => {}
  const signals: AbortSignal[] = []
  const executor: Executor = async function* ({ signal }) {
    signals.push(signal)
    signal.addEventListener('abort', () => wake(), { once: true })
    while (true) {
      const next = queue.shift()
      if (next === 'end') return
      if (next instanceof Error) throw next
      if (next) yield next
      else if (signal.aborted) return
      else await new Promise<void>((resolve) => (wake = resolve))
    }
  }
  return {
    executor,
    signals,
    push(...items: (Update | Error | 'end')[]) {
      queue.push(...items)
      wake()
    },
  }
}
async function collect(events: AsyncIterable<StreamResponse>) {
  const all: StreamResponse[] = []
  for await (const event of events) all.push(event)
  return all
}
const states = (events: StreamResponse[]) =>
  events.map((e) => (e.task ?? e.statusUpdate)?.status.state ?? 'artifact')
const rejects = (reason: string) => expect.objectContaining({ reason })
const settle = () => new Promise((resolve) => setImmediate(resolve))

test('a blocking send waits for the final state and returns every artifact', async () => {
  const { service } = setup(script(working, chunk('Hel'), chunk('lo', true), done))
  const task = await service.send('alice', say('hi', { contextId: 'ctx' }))
  expect(task).toMatchObject({
    contextId: 'ctx',
    status: { state: 'TASK_STATE_COMPLETED' },
    artifacts: [{ artifactId: 'reply', parts: [{ text: 'Hel' }, { text: 'lo' }] }],
    history: [{ role: 'ROLE_USER', parts: [{ text: 'hi' }], taskId: task.id, contextId: 'ctx' }],
  })
  expect(task.status.timestamp).toMatch(/^2026-01-01T00:00:\d\d\.000Z$/)
  expect(await service.get('alice', task.id)).toEqual(task)
})

test('the executor receives the authenticated peer and a server generated task ID', async () => {
  const seen: unknown[] = []
  const { service } = setup(async function* (execution) {
    const { principal, message, metadata, acceptedOutputModes } = execution
    seen.push({ principal, id: execution.task.id, message, metadata, acceptedOutputModes })
    yield done
  })
  const request = say('hi', { metadata: { from: 'mallory' } })
  const task = await service.send('alice', {
    ...request,
    metadata: { hop: 1 },
    configuration: { acceptedOutputModes: ['text/plain'] },
  })
  expect(seen).toEqual([
    {
      principal: 'alice',
      id: task.id,
      message: { ...request.message, taskId: task.id, contextId: task.contextId },
      metadata: { hop: 1 },
      acceptedOutputModes: ['text/plain'],
    },
  ])
})

test('a new artifact ID is added and a repeated one replaces the earlier content', async () => {
  const other: Update = { artifact: { artifactId: 'other', parts: [{ text: 'b' }] }, append: true }
  const { service } = setup(script(chunk('old'), other, chunk('new'), done))
  const { artifacts } = await service.send('alice', say('hi'))
  expect(artifacts!.map((a) => a.parts)).toEqual([[{ text: 'new' }], [{ text: 'b' }]])
})

test('a non-blocking send returns before the work ends', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const { id, status } = await service.send('alice', later(say('hi')))
  expect(status.state).toBe('TASK_STATE_SUBMITTED')
  const events = collect(await service.subscribe('alice', id))
  agent.push(done)
  expect(states(await events)).toEqual(['TASK_STATE_SUBMITTED', 'TASK_STATE_COMPLETED'])
})

test('a disconnected blocking caller stops waiting while the task continues', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const control = new AbortController()
  const call = service.send('alice', say('hi'), control.signal)
  await settle()
  control.abort(Error('GONE'))
  await expect(call).rejects.toThrow('GONE')
  expect(agent.signals[0]!.aborted).toBe(false)
  const [task] = (await service.list('alice', {})).tasks
  const events = collect(await service.subscribe('alice', task!.id))
  agent.push(done)
  expect(states(await events).at(-1)).toBe('TASK_STATE_COMPLETED')
  await expect(
    service.send('alice', say('again'), AbortSignal.abort(Error('GONE'))),
  ).rejects.toThrow('GONE')
})

test('a stream opens with the task and delivers updates in order', async () => {
  const { service } = setup(script(working, chunk('a'), chunk('b', true, true), done))
  const events = await collect(await service.stream('alice', say('hi')))
  expect(states(events)).toEqual([
    'TASK_STATE_SUBMITTED',
    'TASK_STATE_WORKING',
    'artifact',
    'artifact',
    'TASK_STATE_COMPLETED',
  ])
  const { id, contextId } = events[0]!.task!
  expect(events[3]!.artifactUpdate).toEqual({
    taskId: id,
    contextId,
    artifact: { artifactId: 'reply', parts: [{ text: 'b' }] },
    append: true,
    lastChunk: true,
  })
  expect(events[2]!.artifactUpdate).not.toHaveProperty('lastChunk')
  for (const { statusUpdate } of events.slice(4)) expect(statusUpdate!.taskId).toBe(id)
})

test('parallel streams receive the same events and closing one leaves the others open', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const first = await service.stream('alice', say('hi'))
  const closing = first[Symbol.asyncIterator]()
  const id = (await closing.next()).value.task.id
  const one = collect(await service.subscribe('alice', id))
  const two = collect(await service.subscribe('alice', id))
  const waiting = closing.next()
  await closing.return!()
  expect((await waiting).done).toBe(true)
  agent.push(working, chunk('a'), done)
  expect(await one).toEqual(await two)
  expect(states(await one)).toHaveLength(4)
  expect(agent.signals[0]!.aborted).toBe(false)
})

test('a task waiting for input resumes with its own context and keeps the dialogue', async () => {
  let turn = 0
  const { service } = setup(async function* () {
    yield* turn++ ? [done] : [working, ask]
  })
  const first = await collect(await service.stream('alice', say('book')))
  expect(states(first).at(-1)).toBe('TASK_STATE_INPUT_REQUIRED')
  const { id, contextId } = first[0]!.task!
  await expect(
    service.send('alice', say('two', { taskId: id, contextId: 'other' })),
  ).rejects.toEqual(rejects('INVALID_PARAMS'))
  const task = await service.send('alice', say('two', { taskId: id }))
  expect(task).toMatchObject({ id, contextId, status: { state: 'TASK_STATE_COMPLETED' } })
  expect(task.history!.map((m) => [m.role, m.parts])).toEqual([
    ['ROLE_USER', [{ text: 'book' }]],
    ['ROLE_AGENT', [{ text: 'Which one?' }]],
    ['ROLE_USER', [{ text: 'two' }]],
  ])
  expect(turn).toBe(2)
})

test('a blocking send returns at an interrupted state', async () => {
  const { service } = setup(script(ask))
  const { status } = await service.send('alice', say('hi'))
  expect(status).toMatchObject({
    state: 'TASK_STATE_INPUT_REQUIRED',
    message: { role: 'ROLE_AGENT', parts: [{ text: 'Which one?' }] },
  })
})

test('an immediate answer to a question is never mistaken for a busy task', async () => {
  let turn = 0
  const { service } = setup(async function* () {
    try {
      yield turn++ ? done : ask
    } finally {
      await settle()
    }
  })
  const { id } = await service.send('alice', say('hi'))
  const answer = await service.send('alice', say('two', { taskId: id }))
  expect(answer.status.state).toBe('TASK_STATE_COMPLETED')
})

test('a run that awaits external authorization stays connected and can finish by itself', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const stream = collect(await service.stream('alice', say('deploy')))
  await settle()
  const { id } = (await service.list('alice', {})).tasks[0]!
  agent.push({ state: 'TASK_STATE_AUTH_REQUIRED' })
  await settle()
  await expect(service.send('alice', say('ok', { taskId: id }))).rejects.toEqual(
    rejects('UNSUPPORTED_OPERATION'),
  )
  await expect(service.publish('alice', id, done)).rejects.toEqual(rejects('UNSUPPORTED_OPERATION'))
  agent.push(done)
  expect(states(await stream).slice(1)).toEqual([
    'TASK_STATE_AUTH_REQUIRED',
    'TASK_STATE_COMPLETED',
  ])
})

test('a run may stop while authorization is outstanding and resume with a message', async () => {
  let turn = 0
  const { service } = setup(async function* () {
    yield turn++ ? done : { state: 'TASK_STATE_AUTH_REQUIRED' }
  })
  const events = await collect(await service.stream('alice', say('deploy')))
  expect(states(events).at(-1)).toBe('TASK_STATE_AUTH_REQUIRED')
  const { id } = events[0]!.task!
  expect((await service.send('alice', say('ok', { taskId: id }))).status.state).toBe(
    'TASK_STATE_COMPLETED',
  )
})

test('a failing store releases waiting callers with an error', async () => {
  const store = memoryTasks()
  let saves = 0
  const service = createTasks({
    executor: script(working, done),
    store: {
      ...store,
      save(principal, task) {
        if (saves++) throw Error('DISK')
        return store.save(principal, task)
      },
    },
    inputModes: ['text/plain'],
  })
  await expect(service.send('alice', say('hi'))).rejects.toThrow('DISK')
})

test('messages cannot reach a finished, busy or unknown task', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const { id } = await service.send('alice', later(say('hi')))
  const followUp = (taskId: string) => service.send('alice', say('more', { taskId }))
  await expect(followUp(id)).rejects.toEqual(rejects('UNSUPPORTED_OPERATION'))
  await expect(followUp('missing')).rejects.toEqual(rejects('TASK_NOT_FOUND'))
  const events = collect(await service.subscribe('alice', id))
  agent.push(done)
  await events
  await expect(followUp(id)).rejects.toEqual(rejects('UNSUPPORTED_OPERATION'))
  await expect(service.subscribe('alice', id)).rejects.toEqual(rejects('UNSUPPORTED_OPERATION'))
})

test('another peer cannot detect, read, follow, continue or cancel a task', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const { id } = await service.send('alice', later(say('hi')))
  for (const attempt of [
    () => service.get('mallory', id),
    () => service.subscribe('mallory', id),
    () => service.cancel('mallory', id),
    () => service.send('mallory', say('x', { taskId: id })),
    () => service.publish('mallory', id, done),
  ])
    await expect(attempt()).rejects.toEqual(rejects('TASK_NOT_FOUND'))
  expect(await service.list('mallory', {})).toMatchObject({ tasks: [], totalSize: 0 })
  expect(agent.signals[0]!.aborted).toBe(false)
})

test('redelivery of the same message never repeats the work', async () => {
  let runs = 0
  const agent = manual()
  const { service } = setup((execution) => {
    runs++
    return agent.executor(execution)
  })
  const request = say('pay')
  const [a, b] = [service.send('alice', request), service.send('alice', request)]
  await settle()
  agent.push(done)
  expect((await a).id).toBe((await b).id)
  expect(await service.send('alice', request)).toEqual(await a)
  expect(states(await collect(await service.stream('alice', request)))).toEqual([
    'TASK_STATE_COMPLETED',
  ])
  expect(runs).toBe(1)
  await service.send('bob', later(request))
  expect(runs).toBe(2)
})

test('a reused message ID with other content or context is a new message', async () => {
  const { service } = setup(script(ask))
  const first = say('pay', { contextId: 'a' })
  const { id } = await service.send('alice', first)
  const ids = new Set([id])
  for (const change of [{ parts: [{ text: 'pay more' }] }, { contextId: 'b' }]) {
    const other = { message: { ...first.message, ...change } }
    ids.add((await service.send('alice', other)).id)
    ids.add((await service.send('alice', other)).id)
  }
  expect(ids.size).toBe(3)
  const answer = { message: { ...first.message, taskId: id } }
  expect((await service.send('alice', answer)).history).toHaveLength(1)
  const other = { message: { ...answer.message, parts: [{ text: 'two' }] } }
  expect((await service.send('alice', other)).id).toBe(id)
  const { history } = await service.get('alice', id)
  expect(history!.map((m) => m.role)).toEqual(['ROLE_USER', 'ROLE_AGENT', 'ROLE_USER'])
})

test('failures end the task without exposing the internal error', async () => {
  for (const executor of [
    script(working),
    // eslint-disable-next-line require-yield
    async function* (): AsyncGenerator<Update> {
      throw Error('secret path /home/alice')
    },
  ]) {
    const { service } = setup(executor)
    const task = await service.send('alice', say('hi'))
    expect(task.status.state).toBe('TASK_STATE_FAILED')
    expect(JSON.stringify(task)).not.toContain('secret')
  }
})

test('updates after a final state are ignored', async () => {
  const { service } = setup(script(done, working, chunk('late')))
  const { id } = await service.send('alice', say('hi'))
  await settle()
  const task = await service.get('alice', id)
  expect(task.status.state).toBe('TASK_STATE_COMPLETED')
  expect(task).not.toHaveProperty('artifacts')
})

test('a cleanup error cannot overwrite a committed result', async () => {
  const { service } = setup(async function* () {
    try {
      yield done
    } finally {
      throw Error('CLEANUP')
    }
  })
  const { id } = await service.send('alice', say('hi'))
  await settle()
  expect((await service.get('alice', id)).status.state).toBe('TASK_STATE_COMPLETED')
})

test('an uncertain write stays open until the outcome is published', async () => {
  for (const ending of ['end', Error('lost')] as const) {
    const agent = manual()
    const { service } = setup(agent.executor)
    const stream = collect(await service.stream('alice', say('write')))
    const parts = [{ text: 'Checking the result' }]
    agent.push({ state: 'TASK_STATE_WORKING', parts, detached: true }, ending)
    await settle()
    const [task] = (await service.list('alice', {})).tasks
    expect(task!.status.state).toBe('TASK_STATE_WORKING')
    await expect(service.cancel('alice', task!.id)).rejects.toEqual(rejects('TASK_NOT_CANCELABLE'))
    await service.publish('alice', task!.id, done)
    expect(states(await stream).at(-1)).toBe('TASK_STATE_COMPLETED')
    await expect(service.publish('alice', task!.id, working)).rejects.toEqual(
      rejects('UNSUPPORTED_OPERATION'),
    )
  }
})

test('cancellation stops the run once and is refused after the end', async () => {
  const agent = manual()
  const { service } = setup(agent.executor)
  const { id } = await service.send('alice', later(say('hi')))
  const both = await Promise.all([service.cancel('alice', id), service.cancel('alice', id)])
  expect(both.map((t) => t.status.state)).toEqual(['TASK_STATE_CANCELED', 'TASK_STATE_CANCELED'])
  expect(agent.signals[0]!.aborted).toBe(true)
  await expect(service.cancel('alice', id)).rejects.toEqual(rejects('TASK_NOT_CANCELABLE'))
})

test('cancellation cannot claim to undo an uncertain write or finished work', async () => {
  for (const [last, state] of [
    [{ ...working, detached: true }, 'TASK_STATE_WORKING'],
    [done, 'TASK_STATE_COMPLETED'],
  ] as [Update, string][]) {
    const { service } = setup(async function* ({ signal }) {
      yield working
      await new Promise((resolve) => signal.addEventListener('abort', resolve))
      yield last
    })
    const { id } = await service.send('alice', later(say('write')))
    await settle()
    await expect(service.cancel('alice', id)).rejects.toEqual(rejects('TASK_NOT_CANCELABLE'))
    expect((await service.get('alice', id)).status.state).toBe(state)
  }
})

test('a task waiting for input can be canceled without a running executor', async () => {
  const { service } = setup(script(ask))
  const { id } = await service.send('alice', say('hi'))
  const watching = collect(await service.subscribe('alice', id))
  expect((await service.cancel('alice', id)).status.state).toBe('TASK_STATE_CANCELED')
  expect(states(await watching)).toEqual(['TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_CANCELED'])
})

test('history length limits messages and zero omits the field', async () => {
  const { service } = setup(script({ ...ask, state: 'TASK_STATE_WORKING' }, done))
  const request = say('hi')
  const task = await service.send('alice', { ...request, configuration: { historyLength: 1 } })
  expect(task.history!.map((m) => m.role)).toEqual(['ROLE_AGENT'])
  expect(await service.get('alice', task.id, 0)).not.toHaveProperty('history')
  expect((await service.get('alice', task.id, 9)).history).toHaveLength(2)
  const [first] = await collect(
    await service.stream('alice', { ...request, configuration: { historyLength: 0 } }),
  )
  expect(first!.task).not.toHaveProperty('history')
})

test('reject unsupported input before creating a task', async () => {
  const { service } = setup(script(done))
  const send = (request: SendRequest) => service.send('alice', request)
  for (const parts of [
    [{ data: {} }],
    [{ url: 'https://x.example' }],
    [{ raw: 'aGk=', mediaType: 'image/png' }],
  ])
    await expect(send(say('', { parts }))).rejects.toEqual(rejects('CONTENT_TYPE_NOT_SUPPORTED'))
  await expect(send(say('x', { role: 'ROLE_AGENT' }))).rejects.toEqual(rejects('INVALID_PARAMS'))
  const push = { taskPushNotificationConfig: { url: 'https://x.example' } }
  await expect(send({ ...say('x'), configuration: push })).rejects.toEqual(
    rejects('PUSH_NOTIFICATION_NOT_SUPPORTED'),
  )
  expect((await service.list('alice', {})).totalSize).toBe(0)
  const plain = [{ text: 'x', mediaType: 'Text/Plain; charset=utf-8' }]
  expect((await send(say('', { parts: plain }))).status.state).toBe('TASK_STATE_COMPLETED')
})

test('listing is newest first, filtered and paged by a stable cursor', async () => {
  const { service } = setup(script(chunk('x'), done))
  const ids: string[] = []
  for (const contextId of ['a', 'b', 'a'])
    ids.unshift((await service.send('alice', say('hi', { contextId }))).id)
  const page = await service.list('alice', { pageSize: 2 })
  expect(page).toMatchObject({ pageSize: 2, totalSize: 3 })
  expect(page.tasks.map((t) => t.id)).toEqual(ids.slice(0, 2))
  expect(page.tasks[0]).not.toHaveProperty('artifacts')
  await service.send('alice', say('newer'))
  const rest = await service.list('alice', { pageSize: 2, pageToken: page.nextPageToken })
  expect(rest.tasks.map((t) => t.id)).toEqual(ids.slice(2))
  expect(rest.nextPageToken).toBe('')
  await expect(service.list('alice', { pageToken: 'bad' })).rejects.toEqual(
    rejects('INVALID_PARAMS'),
  )
  const only = async (request: Parameters<typeof service.list>[1]) =>
    (await service.list('alice', request)).tasks.map((t) => t.id)
  expect(await only({ contextId: 'b' })).toEqual([ids[1]])
  expect(await only({ status: 'TASK_STATE_FAILED' })).toEqual([])
  const statusTimestampAfter = page.tasks[1]!.status.timestamp!
  expect((await only({ statusTimestampAfter })).slice(1)).toEqual(ids.slice(0, 2))
  const [full] = (await service.list('alice', { includeArtifacts: true, historyLength: 0 })).tasks
  expect(full!.artifacts).toHaveLength(1)
  expect(full).not.toHaveProperty('history')
})

test('tasks with the same timestamp are neither skipped nor repeated across pages', async () => {
  const service = createTasks({
    executor: script(done),
    store: memoryTasks(),
    inputModes: ['text/plain'],
    now: () => 0,
  })
  const ids = []
  for (let i = 0; i < 5; i++) ids.push((await service.send('alice', say('hi'))).id)
  const seen: string[] = []
  let pageToken: string | undefined
  do {
    const page = await service.list('alice', { pageSize: 2, pageToken })
    seen.push(...page.tasks.map((t) => t.id))
    pageToken = page.nextPageToken
  } while (pageToken)
  expect(seen.sort()).toEqual(ids.sort())
})

test('default clock and IDs are real, and stored tasks are detached from callers', async () => {
  const store = memoryTasks()
  const service = createTasks({ executor: script(done), store, inputModes: ['text/plain'] })
  const task = await service.send('alice', say('hi'))
  expect(task.id).toMatch(/^[0-9a-f-]{36}$/)
  expect(Math.abs(Date.parse(task.status.timestamp!) - Date.now())).toBeLessThan(60000)
  task.history!.length = 0
  expect((await service.get('alice', task.id)).history).toHaveLength(1)
})

test('a storage failure is reported and does not block later requests', async () => {
  const store = memoryTasks()
  let broken = true
  const service = createTasks({
    executor: script(done),
    store: {
      ...store,
      save(principal, task) {
        if (broken) throw Error('DISK')
        return store.save(principal, task)
      },
    },
    inputModes: ['text/plain'],
  })
  await expect(service.send('alice', say('hi'))).rejects.toThrow('DISK')
  broken = false
  expect((await service.send('alice', say('hi'))).status.state).toBe('TASK_STATE_COMPLETED')
})

test('image parts use their mime for input modes and attachments affect redelivery', async () => {
  const image = {
    type: 'x-image' as const,
    id: 'i',
    key: 'k',
    iv: 'v',
    mime: 'image/webp' as const,
    width: 640,
    height: 480,
  }
  const request: SendRequest = {
    message: {
      messageId: 'img',
      role: 'ROLE_USER',
      parts: [{ text: '[图片]' }, image],
      attachments: [{ mime: 'image/webp', data: 'aGVsbG8=' }],
    },
  }
  const { service } = setup(script(done))
  await expect(service.send('alice', request)).rejects.toEqual(
    rejects('CONTENT_TYPE_NOT_SUPPORTED'),
  )
  const accepting = createTasks({
    executor: script(done),
    store: memoryTasks(),
    inputModes: ['text/plain', 'image/webp'],
  })
  const first = await accepting.send('alice', request)
  expect((await accepting.send('alice', request)).id).toBe(first.id)
  const changed = await accepting.send('alice', {
    message: {
      ...request.message,
      attachments: [{ mime: 'image/webp', data: 'd29ybGQ=' }],
    },
  })
  expect(changed.id).not.toBe(first.id)
})
