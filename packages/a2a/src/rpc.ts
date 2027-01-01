import { A2AError, type Reason } from './errors.js'
import {
  type SendRequest,
  parseCancelRequest,
  parseGetRequest,
  parseListRequest,
  parseSendRequest,
  parseSubscribeRequest,
  PROTOCOL_VERSION,
} from './model.js'
import { InvalidField, struct, type JsonObject } from './schema.js'
import type { TaskService } from './tasks.js'

export interface Caller {
  /** Set by the transport after authentication. Request content can never change it. */
  principal: string
  /** The A2A-Version service parameter. */
  version?: string
  signal?: AbortSignal
}
/** One JSON text, or one JSON text per stream event. */
export type Reply = string | AsyncIterable<string>
export type Rpc = (body: string, caller: Caller) => Promise<Reply>

type Id = string | number | null
type Method = (params: unknown, caller: Caller) => Promise<unknown>

const refuse = (reason: Reason) => async () => {
  throw new A2AError(reason)
}
const noPush = refuse('PUSH_NOTIFICATION_NOT_SUPPORTED')
const isId = (id: unknown): id is string | number => typeof id === 'string' || Number.isInteger(id)

function known(error: unknown): A2AError {
  if (error instanceof A2AError) return error
  if (error instanceof InvalidField) return new A2AError('INVALID_PARAMS', { field: error.path })
  // Anything else may describe private state.
  return new A2AError('INTERNAL_ERROR')
}
function failure(id: Id, cause: unknown) {
  const { code, message, reason, metadata } = known(cause)
  const info = {
    '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
    reason,
    domain: 'a2a-protocol.org',
    metadata,
  }
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, data: [info] } })
}
const success = (id: Id, result: unknown) => JSON.stringify({ jsonrpc: '2.0', id, result })

function decode(body: string): JsonObject {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    throw new A2AError('PARSE_ERROR')
  }
  return { ...(value as JsonObject) }
}

export function createRpc(
  tasks: TaskService,
  options: { direct?(request: SendRequest): boolean } = {},
): Rpc {
  const unary = new Map<unknown, Method>([
    [
      'SendMessage',
      async (params, { principal, signal }) => {
        const request = parseSendRequest(params, 'params')
        const direct = options.direct?.(request)
        const task = await tasks.send(principal, request, signal)
        // Project only a finished message. The durable task still owns redelivery.
        if (
          direct &&
          task.status.state === 'TASK_STATE_COMPLETED' &&
          task.status.message &&
          !task.artifacts?.length
        ) {
          const { taskId: _, ...message } = task.status.message
          return { message }
        }
        return { task }
      },
    ],
    [
      'GetTask',
      async (params, { principal }) => {
        const wire = struct(params, 'params')
        if ('history_length' in wire) {
          if ('historyLength' in wire) throw new InvalidField('params.historyLength')
          wire.historyLength = wire.history_length
        }
        const { id, historyLength } = parseGetRequest(wire, 'params')
        return tasks.get(principal, id, historyLength)
      },
    ],
    [
      'ListTasks',
      async (params, { principal }) => tasks.list(principal, parseListRequest(params, 'params')),
    ],
    [
      'CancelTask',
      async (params, { principal }) =>
        tasks.cancel(principal, parseCancelRequest(params, 'params').id),
    ],
    ['CreateTaskPushNotificationConfig', noPush],
    ['GetTaskPushNotificationConfig', noPush],
    ['ListTaskPushNotificationConfigs', noPush],
    ['DeleteTaskPushNotificationConfig', noPush],
    ['GetExtendedAgentCard', refuse('UNSUPPORTED_OPERATION')],
  ])
  const streaming = new Map<
    unknown,
    (...args: Parameters<Method>) => Promise<AsyncIterable<unknown>>
  >([
    [
      'SendStreamingMessage',
      async (params, { principal }) => tasks.stream(principal, parseSendRequest(params, 'params')),
    ],
    [
      'SubscribeToTask',
      async (params, { principal }) =>
        tasks.subscribe(principal, parseSubscribeRequest(params, 'params').id),
    ],
  ])

  // A generator would skip its cleanup when the reader leaves before the first event.
  function wrap(id: Id, events: AsyncIterable<unknown>): AsyncIterableIterator<string> {
    const source = events[Symbol.asyncIterator]()
    const end = { done: true as const, value: undefined }
    let failed = false
    const self: AsyncIterableIterator<string> = {
      async next() {
        if (failed) return end
        try {
          const { done, value } = await source.next()
          return done ? end : { done, value: success(id, value) }
        } catch (error) {
          failed = true
          return { done: false, value: failure(id, error) }
        }
      },
      async return() {
        await source.return!()
        return end
      },
      [Symbol.asyncIterator]: () => self,
    }
    return self
  }

  return async (body, caller) => {
    let id: Id = null
    try {
      const request = decode(body)
      if (isId(request.id)) id = request.id
      if (request.jsonrpc !== '2.0' || typeof request.method !== 'string' || id === null)
        throw new A2AError('INVALID_REQUEST')
      if (caller.version !== PROTOCOL_VERSION)
        throw new A2AError('VERSION_NOT_SUPPORTED', { supported: PROTOCOL_VERSION })
      const params = request.params ?? {}
      const stream = streaming.get(request.method)
      if (stream) return wrap(id, await stream(params, caller))
      const method = unary.get(request.method)
      if (!method) throw new A2AError('METHOD_NOT_FOUND')
      return success(id, await method(params, caller))
    } catch (error) {
      return failure(id, error)
    }
  }
}
