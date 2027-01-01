import { A2AError } from './errors.js'
import { feed, type Feed } from './feed.js'
import { interrupted, terminal } from './model.js'
import type {
  Artifact,
  ListRequest,
  ListResponse,
  Message,
  Part,
  SendRequest,
  StreamResponse,
  Task,
  TaskState,
} from './model.js'
import type { JsonObject } from './schema.js'

export interface Execution {
  /** The authenticated peer. Never derived from message content. */
  principal: string
  task: Task
  message: Message
  metadata?: JsonObject
  acceptedOutputModes?: string[]
  signal: AbortSignal
}
export type Update =
  | {
      state: TaskState
      parts?: Part[]
      /** The run stopped without a known outcome. Only a later publish may settle the task. */
      detached?: true
    }
  | { artifact: Artifact; append?: boolean; lastChunk?: boolean }
export type Executor = (execution: Execution) => AsyncIterable<Update>

type Awaitable<T> = T | Promise<T>
/** Every lookup is scoped to one principal, so a foreign ID looks the same as a missing one. */
export interface TaskStore {
  load(principal: string, id: string): Awaitable<Task | undefined>
  /** Every task whose history has a peer message with this ID. */
  find(principal: string, messageId: string): Awaitable<Task[]>
  save(principal: string, task: Task): Awaitable<void>
  list(principal: string): Awaitable<Task[]>
}
export interface TaskOptions {
  executor: Executor
  store: TaskStore
  inputModes: readonly string[]
  now?: () => number
  id?: () => string
}
export interface TaskService {
  send(principal: string, request: SendRequest, signal?: AbortSignal): Promise<Task>
  stream(principal: string, request: SendRequest): Promise<AsyncIterable<StreamResponse>>
  get(principal: string, id: string, historyLength?: number): Promise<Task>
  list(principal: string, request: ListRequest): Promise<ListResponse>
  cancel(principal: string, id: string): Promise<Task>
  subscribe(principal: string, id: string): Promise<AsyncIterable<StreamResponse>>
  publish(principal: string, id: string, update: Update): Promise<Task>
}

// Peers may reuse an ID by mistake, so only an equal message counts as a redelivery.
const received = ({ history }: Task, { messageId, contextId, taskId, parts, attachments }: Message) =>
  history!.some(
    (m) =>
      m.role === 'ROLE_USER' &&
      m.messageId === messageId &&
      (!contextId || m.contextId === contextId) &&
      (!taskId || m.taskId === taskId) &&
      JSON.stringify(m.parts) === JSON.stringify(parts) &&
      JSON.stringify(m.attachments) === JSON.stringify(attachments),
  )
const settled = (task: Task) => terminal(task.status.state) || interrupted(task.status.state)
// Status time first, then ID, so equal times still have one total order.
const position = (task: Task) => task.status.timestamp + '_' + task.id

function mediaType(part: Part) {
  if ('mime' in part) return part.mime
  const fallback =
    'text' in part ? 'text/plain' : 'data' in part ? 'application/json' : 'application/octet-stream'
  return (part.mediaType ?? fallback).split(';', 1)[0]!.trim().toLowerCase()
}
function view(task: Task, historyLength?: number): Task {
  if (historyLength === undefined) return task
  const { history, ...rest } = task
  return historyLength === 0 ? rest : { ...rest, history: history!.slice(-historyLength) }
}

type Run = { control: AbortController; done: Promise<void> }
type Listener = { feed: Feed; untilIdle: boolean }

export function createTasks({
  executor,
  store,
  inputModes,
  now = Date.now,
  id: createId = () => crypto.randomUUID(),
}: TaskOptions): TaskService {
  const runs = new Map<string, Run>()
  const listeners = new Map<string, Set<Listener>>()
  const keyOf = (principal: string, id: string) => JSON.stringify([principal, id])

  // Read, save and broadcast as one step. Every listener therefore sees one order.
  let tail: Promise<unknown> = Promise.resolve()
  function exclusive<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action)
    tail = result.catch(() => {})
    return result
  }
  async function find(principal: string, id: string) {
    const task = await store.load(principal, id)
    if (!task) throw new A2AError('TASK_NOT_FOUND', { taskId: id })
    return task
  }

  function idle(key: string, task: Task, listener: Listener) {
    const { state } = task.status
    if (terminal(state) || (listener.untilIdle && interrupted(state) && !runs.has(key)))
      listener.feed.close()
  }
  function each(key: string, action: (listener: Listener) => void) {
    for (const listener of [...(listeners.get(key) ?? [])]) action(listener)
  }
  function listen(principal: string, task: Task, untilIdle: boolean, historyLength?: number) {
    const key = keyOf(principal, task.id)
    const group = listeners.get(key) ?? new Set()
    listeners.set(key, group)
    const listener: Listener = {
      untilIdle,
      feed: feed({ task: view(task, historyLength) }, () => {
        group.delete(listener)
        if (!group.size && listeners.get(key) === group) listeners.delete(key)
      }),
    }
    group.add(listener)
    idle(key, task, listener)
    return listener.feed
  }
  async function commit(principal: string, task: Task, event: StreamResponse) {
    await store.save(principal, task)
    const key = keyOf(principal, task.id)
    each(key, (listener) => {
      listener.feed.push(event)
      idle(key, task, listener)
    })
    return task
  }
  function setStatus(principal: string, task: Task, state: TaskState, parts?: Part[]) {
    const { id: taskId, contextId } = task
    const status: Task['status'] = { state, timestamp: new Date(now()).toISOString() }
    if (parts)
      status.message = {
        messageId: createId(),
        role: 'ROLE_AGENT',
        taskId,
        contextId,
        parts,
      }
    const history = [...task.history!]
    if (task.status.message) history.push(task.status.message)
    return commit(
      principal,
      { ...task, status, history },
      { statusUpdate: { taskId, contextId: contextId!, status } },
    )
  }
  function apply(principal: string, task: Task, update: Update) {
    if ('state' in update) return setStatus(principal, task, update.state, update.parts)
    const { artifact, append, lastChunk } = update
    const artifacts = [...(task.artifacts ?? [])]
    const index = artifacts.findIndex((a) => a.artifactId === artifact.artifactId)
    if (index < 0) artifacts.push(artifact)
    else
      artifacts[index] = append
        ? { ...artifacts[index]!, parts: [...artifacts[index]!.parts, ...artifact.parts] }
        : artifact
    return commit(
      principal,
      { ...task, artifacts },
      {
        artifactUpdate: {
          taskId: task.id,
          contextId: task.contextId!,
          artifact,
          ...(append !== undefined && { append }),
          ...(lastChunk !== undefined && { lastChunk }),
        },
      },
    )
  }

  async function drive(principal: string, execution: Execution) {
    const { id } = execution.task
    const key = keyOf(principal, id)
    let held = false
    let failed = false
    let finished = false
    try {
      for await (const update of executor(execution)) {
        held = 'state' in update && update.detached === true
        const last =
          'state' in update &&
          (terminal(update.state) || update.state === 'TASK_STATE_INPUT_REQUIRED')
        await exclusive(async () => {
          // Release the run first so an immediate answer is accepted.
          if (last) runs.delete(key)
          await apply(principal, await find(principal, id), update)
          finished = last
        })
        if (finished) break
      }
    } catch {
      // The cause may contain private data. Only the state change is visible to the peer.
      failed = true
    }
    if (finished) return
    await exclusive(async () => {
      runs.delete(key)
      const task = await find(principal, id)
      if (execution.signal.aborted && !held) await setStatus(principal, task, 'TASK_STATE_CANCELED')
      else if (!held && (failed || !interrupted(task.status.state)))
        await setStatus(principal, task, 'TASK_STATE_FAILED')
      else each(key, (listener) => idle(key, task, listener))
    }).catch((error) => each(key, (listener) => listener.feed.close(error)))
  }

  function validate({ message, configuration }: SendRequest) {
    if (message.role !== 'ROLE_USER')
      throw new A2AError('INVALID_PARAMS', { field: 'message.role' })
    if (configuration?.taskPushNotificationConfig)
      throw new A2AError('PUSH_NOTIFICATION_NOT_SUPPORTED')
    for (const type of message.parts.map(mediaType))
      if (!inputModes.includes(type))
        throw new A2AError('CONTENT_TYPE_NOT_SUPPORTED', { mediaType: type })
  }
  async function continued(principal: string, { taskId, contextId }: Message) {
    const task = await find(principal, taskId!)
    if (contextId && contextId !== task.contextId)
      throw new A2AError('INVALID_PARAMS', { field: 'message.contextId' })
    if (!interrupted(task.status.state) || runs.has(keyOf(principal, task.id)))
      throw new A2AError('UNSUPPORTED_OPERATION', { taskId: task.id })
    return task
  }
  function admit(principal: string, request: SendRequest, untilIdle: boolean) {
    const { configuration, metadata } = request
    const limit = configuration?.historyLength
    return exclusive(async () => {
      validate(request)
      const candidates = await store.find(principal, request.message.messageId)
      const known = candidates.find((task) => received(task, request.message))
      if (known) return { task: known, events: listen(principal, known, untilIdle, limit) }
      const previous = request.message.taskId && (await continued(principal, request.message))
      const taskId = previous ? previous.id : createId()
      const contextId = previous ? previous.contextId! : (request.message.contextId ?? createId())
      const message = { ...request.message, taskId, contextId }
      const base: Task = previous || {
        id: taskId,
        contextId,
        status: { state: 'TASK_STATE_SUBMITTED' },
        history: [],
      }
      // The question belongs before the answer in the shared dialogue.
      const question = base.status.message ? [base.status.message] : []
      const task = await setStatus(
        principal,
        {
          ...base,
          status: { state: base.status.state },
          history: [...base.history!, ...question, message],
        },
        'TASK_STATE_SUBMITTED',
      )
      const events = listen(principal, task, untilIdle, limit)
      const control = new AbortController()
      const run: Run = { control, done: Promise.resolve() }
      runs.set(keyOf(principal, taskId), run)
      run.done = drive(principal, {
        principal,
        task,
        message,
        metadata,
        acceptedOutputModes: configuration?.acceptedOutputModes,
        signal: control.signal,
      })
      return { task, events }
    })
  }

  return {
    async send(principal, request, signal) {
      signal?.throwIfAborted()
      const { task, events } = await admit(principal, request, true)
      const limit = request.configuration?.historyLength
      const stop = () => void events.return!()
      if (request.configuration?.returnImmediately || settled(task)) {
        stop()
        return view(task, limit)
      }
      signal?.addEventListener('abort', stop, { once: true })
      try {
        for await (const { statusUpdate } of events)
          if (statusUpdate && settled({ id: task.id, status: statusUpdate.status })) break
      } finally {
        signal?.removeEventListener('abort', stop)
      }
      signal?.throwIfAborted()
      return view(await find(principal, task.id), limit)
    },
    async stream(principal, request) {
      return (await admit(principal, request, true)).events
    },
    async get(principal, id, historyLength) {
      return view(await find(principal, id), historyLength)
    },
    async list(principal, request) {
      const { contextId, status, statusTimestampAfter, pageToken, pageSize = 50 } = request
      if (pageToken !== undefined && !/^\d{4}-[^_]+Z_./.test(pageToken))
        throw new A2AError('INVALID_PARAMS', { field: 'pageToken' })
      const since = statusTimestampAfter ? Date.parse(statusTimestampAfter) : 0
      const matching = (await store.list(principal))
        .filter(
          (task) =>
            (!contextId || task.contextId === contextId) &&
            (!status || task.status.state === status) &&
            Date.parse(task.status.timestamp!) >= since,
        )
        .sort((a, b) => (position(a) < position(b) ? 1 : -1))
      const rest = pageToken ? matching.filter((task) => position(task) < pageToken) : matching
      const page = rest.slice(0, pageSize)
      return {
        tasks: page.map((task) => {
          const { artifacts = [], ...summary } = view(task, request.historyLength)
          return request.includeArtifacts ? { ...summary, artifacts } : summary
        }),
        nextPageToken: rest.length > pageSize ? position(page.at(-1)!) : '',
        pageSize,
        totalSize: matching.length,
      }
    },
    async cancel(principal, id) {
      const refuse = () => new A2AError('TASK_NOT_CANCELABLE', { taskId: id })
      const pending = await exclusive(async () => {
        const task = await find(principal, id)
        const run = runs.get(keyOf(principal, id))
        if (run) {
          run.control.abort()
          return run
        }
        if (!interrupted(task.status.state)) throw refuse()
        await setStatus(principal, task, 'TASK_STATE_CANCELED')
      })
      await pending?.done
      const task = await find(principal, id)
      if (task.status.state !== 'TASK_STATE_CANCELED') throw refuse()
      return task
    },
    subscribe(principal, id) {
      return exclusive(async () => {
        const task = await find(principal, id)
        if (terminal(task.status.state)) throw new A2AError('UNSUPPORTED_OPERATION', { taskId: id })
        return listen(principal, task, false)
      })
    },
    publish(principal, id, update) {
      return exclusive(async () => {
        const task = await find(principal, id)
        if (terminal(task.status.state) || runs.has(keyOf(principal, id)))
          throw new A2AError('UNSUPPORTED_OPERATION', { taskId: id })
        return apply(principal, task, update)
      })
    },
  }
}
