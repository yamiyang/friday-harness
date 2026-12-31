import { A2AError, peerError } from './errors.js'
import {
  interrupted,
  parseListResponse,
  parseSendResponse,
  parseStreamResponse,
  parseTask,
  terminal,
} from './model.js'
import type {
  ListRequest,
  ListResponse,
  SendRequest,
  SendResponse,
  StreamResponse,
  Task,
} from './model.js'
import type { Check, JsonObject } from './schema.js'

/** Deliver one JSON-RPC request and yield each JSON-RPC response text. */
export type Transport = (body: string, signal?: AbortSignal) => AsyncIterable<string>

export interface Client {
  send(request: SendRequest, signal?: AbortSignal): Promise<SendResponse>
  /** Fails with STREAM_INTERRUPTED when the connection ends before a result. */
  stream(request: SendRequest, signal?: AbortSignal): AsyncIterable<StreamResponse>
  get(id: string, historyLength?: number, signal?: AbortSignal): Promise<Task>
  list(request: ListRequest, signal?: AbortSignal): Promise<ListResponse>
  cancel(id: string, signal?: AbortSignal): Promise<Task>
  subscribe(id: string, signal?: AbortSignal): AsyncIterable<StreamResponse>
}

const invalid = () => new A2AError('INVALID_AGENT_RESPONSE')

function unwrap<T>(text: string, id: number, parse: Check<T>): T {
  let code: unknown
  try {
    const reply = JSON.parse(text) as JsonObject
    if (reply.jsonrpc !== '2.0' || reply.id !== id) throw invalid()
    if (reply.error === undefined) return parse(reply.result, 'result')
    if (reply.result === undefined) code = (reply.error as JsonObject).code
  } catch {
    throw invalid()
  }
  throw Number.isInteger(code) ? peerError(code as number) : invalid()
}

export function createClient(transport: Transport, tenant?: string): Client {
  let sequence = 0
  async function* call<T>(method: string, params: object, parse: Check<T>, signal?: AbortSignal) {
    const id = ++sequence
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, tenant } })
    for await (const text of transport(body, signal)) yield unwrap(text, id, parse)
  }
  async function only<T>(results: AsyncIterable<T>): Promise<T> {
    for await (const result of results) return result
    throw invalid()
  }
  async function same(id: string, results: AsyncIterable<Task>) {
    const task = await only(results)
    if (task.id !== id) throw invalid()
    return task
  }
  async function* follow(
    events: AsyncIterable<StreamResponse>,
    taskId: string | undefined,
    untilIdle: boolean,
  ) {
    let waiting = false
    for await (const event of events) {
      const { task, message, statusUpdate, artifactUpdate } = event
      const id = task?.id ?? (statusUpdate ?? artifactUpdate)?.taskId
      if (id && (taskId ??= id) !== id) throw invalid()
      yield event
      const state = (task ?? statusUpdate)?.status.state
      if (message || (state && terminal(state))) return
      // The opening snapshot of a resumed task may still show the answered question.
      if (untilIdle && statusUpdate?.status.state === 'TASK_STATE_INPUT_REQUIRED') return
      if (state) waiting = interrupted(state)
    }
    if (!waiting) throw Error('STREAM_INTERRUPTED')
  }

  return {
    async send(request, signal) {
      const response = await only(call('SendMessage', request, parseSendResponse, signal))
      const { taskId } = request.message
      if (taskId && response.task && response.task.id !== taskId) throw invalid()
      return response
    },
    stream: (request, signal) =>
      follow(
        call('SendStreamingMessage', request, parseStreamResponse, signal),
        request.message.taskId,
        true,
      ),
    get: (id, historyLength, signal) =>
      same(id, call('GetTask', { id, historyLength }, parseTask, signal)),
    list: (request, signal) => only(call('ListTasks', request, parseListResponse, signal)),
    cancel: (id, signal) => same(id, call('CancelTask', { id }, parseTask, signal)),
    subscribe: (id, signal) =>
      follow(call('SubscribeToTask', { id }, parseStreamResponse, signal), id, false),
  }
}
