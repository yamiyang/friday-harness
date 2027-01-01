import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
  InvalidField,
  interrupted,
  parseAgentCard,
  parseListRequest,
  parseMessage,
  parseSendRequest,
  parseStreamResponse,
  parseTask,
  shapes,
  terminal,
} from '@friday/a2a'

const proto = readFileSync('tests/fixtures/a2a-v1.0.0.proto', 'utf8').replace(/\/\/.*$/gm, '')
const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
function protoMessage(name: string) {
  const start = proto.indexOf('message ' + name + ' {')
  expect(start, name).toBeGreaterThan(-1)
  const body = proto.slice(start, proto.indexOf('\n}', start))
  return [...body.matchAll(/^\s*(?:optional |repeated )?[\w.<>, ]+ (\w+) = \d+(.*);$/gm)].map(
    (m) => ({ name: camel(m[1]!), required: m[2]!.includes('REQUIRED') }),
  )
}

const message = { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'hi' }] }
const status = { state: 'TASK_STATE_WORKING', timestamp: '2026-01-01T00:00:00.000Z' }
const task = { id: 't1', contextId: 'c1', status }
const card = {
  name: 'Friday',
  description: 'Agent',
  version: '1',
  supportedInterfaces: [
    { url: 'https://a.example/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
  capabilities: { streaming: true, pushNotifications: false },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [{ id: 'chat', name: 'Chat', description: 'Talk', tags: ['chat'] }],
}
function path(run: () => unknown) {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidField)
    return (error as InvalidField).path
  }
  return 'accepted'
}

test.each([
  'Task',
  'TaskStatus',
  'Message',
  'Artifact',
  'TaskStatusUpdateEvent',
  'TaskArtifactUpdateEvent',
  'SendMessageRequest',
  'ListTasksRequest',
  'GetTaskRequest',
  'CancelTaskRequest',
  'SubscribeToTaskRequest',
  'AgentCard',
  'AgentInterface',
  'AgentProvider',
  'AgentCapabilities',
  'AgentExtension',
  'AgentSkill',
  'AgentCardSignature',
])('%s has exactly the fields of the official definition', (name) => {
  const fields = protoMessage(name)
  expect(fields.length).toBeGreaterThan(0)
  const shape = shapes[name] ?? {}
  expect(Object.keys(shape).sort()).toEqual(fields.map((f) => f.name).sort())
  for (const { name: key, required } of fields) {
    const missing = path(() => shape[key]!(undefined, key))
    expect(missing, name + '.' + key).toBe(required ? key : 'accepted')
  }
})

test('a message keeps every known field and drops unrecognized ones', () => {
  const full = {
    ...message,
    contextId: 'c',
    taskId: 't',
    metadata: { any: [1, null] },
    extensions: ['https://x.example/v1'],
    referenceTaskIds: ['t0'],
  }
  expect(parseMessage({ ...full, future: 1 }, 'message')).toEqual(full)
})

test('unset protobuf values are omitted rather than stored as null or an empty string', () => {
  const parsed = parseMessage({ ...message, contextId: '', taskId: null }, 'message')
  expect(Object.keys(parsed).sort()).toEqual(['messageId', 'parts', 'role'])
})

test.each([
  [{ text: '' }],
  [{ raw: 'aGk=', mediaType: 'image/png', filename: 'a.png' }],
  [{ url: 'https://files.example/a' }],
  [{ data: null }],
  [{ data: { a: [1] }, metadata: { b: 1 } }],
])('accept a part with exactly one content value %j', (part) => {
  expect(parseMessage({ ...message, parts: [part] }, 'message').parts).toEqual([part])
})

test.each([
  [{}, 'message.parts[0]'],
  [{ text: 'a', url: 'https://x.example' }, 'message.parts[0]'],
  [{ text: 1 }, 'message.parts[0].text'],
  [{ raw: 'not base64!' }, 'message.parts[0].raw'],
  [{ text: 'a', metadata: [] }, 'message.parts[0].metadata'],
  ['text', 'message.parts[0]'],
])('reject the malformed part %j and name the field', (part, expected) => {
  expect(path(() => parseMessage({ ...message, parts: [part] }, 'message'))).toBe(expected)
})

test.each([
  [null, 'message'],
  [[], 'message'],
  [{ ...message, messageId: '' }, 'message.messageId'],
  [{ ...message, role: 'ROLE_UNSPECIFIED' }, 'message.role'],
  [{ ...message, role: 'user' }, 'message.role'],
  [{ ...message, parts: [] }, 'message.parts'],
  [{ ...message, parts: 'hi' }, 'message.parts'],
  [{ ...message, extensions: [1] }, 'message.extensions[0]'],
])('reject the malformed message %j', (value, expected) => {
  expect(path(() => parseMessage(value, 'message'))).toBe(expected)
})

test('tasks validate nested artifacts, history and UTC timestamps', () => {
  const full = {
    ...task,
    artifacts: [{ artifactId: 'a', parts: [{ text: 'x' }] }],
    history: [message],
  }
  expect(parseTask(full, 'task')).toEqual(full)
  const at = (timestamp: unknown) =>
    path(() => parseTask({ ...task, status: { ...status, timestamp } }, 'task'))
  expect(at('2026-01-01T00:00:00Z')).toBe('accepted')
  expect(at('2026-01-01T00:00:00+08:00')).toBe('task.status.timestamp')
  expect(at('2026-99-01T00:00:00Z')).toBe('task.status.timestamp')
  expect(path(() => parseTask({ ...task, artifacts: [{ artifactId: 'a' }] }, 'task'))).toBe(
    'task.artifacts[0].parts',
  )
})

test('a stream response carries exactly one payload', () => {
  const statusUpdate = { taskId: 't1', contextId: 'c1', status }
  const artifactUpdate = {
    taskId: 't1',
    contextId: 'c1',
    artifact: { artifactId: 'a', parts: [{ text: 'x' }] },
    append: false,
    lastChunk: true,
  }
  for (const value of [{ task }, { message }, { statusUpdate }, { artifactUpdate }])
    expect(parseStreamResponse(value, 'result')).toEqual(value)
  expect(path(() => parseStreamResponse({}, 'result'))).toBe('result')
  expect(path(() => parseStreamResponse({ task, message }, 'result'))).toBe('result')
  expect(
    path(() => parseStreamResponse({ artifactUpdate: { ...artifactUpdate, append: 1 } }, 'result')),
  ).toBe('result.artifactUpdate.append')
})

test('send configuration distinguishes zero history from no limit', () => {
  const send = (configuration?: unknown) => parseSendRequest({ message, configuration }, 'params')
  expect(send()).toEqual({ message })
  expect(send({ historyLength: 0, returnImmediately: true }).configuration).toEqual({
    historyLength: 0,
    returnImmediately: true,
  })
  expect(path(() => send({ historyLength: -1 }))).toBe('params.configuration.historyLength')
  expect(path(() => send({ historyLength: 1.5 }))).toBe('params.configuration.historyLength')
})

test('list filters bound the page size and reject an unspecified state', () => {
  expect(parseListRequest({ pageSize: 100, status: 'TASK_STATE_WORKING' }, 'params')).toEqual({
    pageSize: 100,
    status: 'TASK_STATE_WORKING',
  })
  for (const pageSize of [0, 101])
    expect(path(() => parseListRequest({ pageSize }, 'params'))).toBe('params.pageSize')
  expect(path(() => parseListRequest({ status: 'TASK_STATE_UNSPECIFIED' }, 'params'))).toBe(
    'params.status',
  )
})

test('agent cards preserve security declarations and require an interface', () => {
  const secured = {
    ...card,
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
  }
  expect(parseAgentCard(secured, 'card')).toEqual(secured)
  expect(path(() => parseAgentCard({ ...card, supportedInterfaces: [] }, 'card'))).toBe(
    'card.supportedInterfaces',
  )
})

test('only the four final states are terminal and only two states wait for a client', () => {
  const states = [...proto.matchAll(/^\s*(TASK_STATE_\w+) = \d+;/gm)].map((m) => m[1]!)
  expect(states).toHaveLength(9)
  expect(states.filter(terminal).sort()).toEqual([
    'TASK_STATE_CANCELED',
    'TASK_STATE_COMPLETED',
    'TASK_STATE_FAILED',
    'TASK_STATE_REJECTED',
  ])
  expect(states.filter(interrupted).sort()).toEqual([
    'TASK_STATE_AUTH_REQUIRED',
    'TASK_STATE_INPUT_REQUIRED',
  ])
})

test('messages preserve validated image attachments and x-image parts', () => {
  const attachment = { mime: 'image/webp', data: 'aGVsbG8=' }
  const image = {
    type: 'x-image',
    id: 'i',
    key: 'k',
    iv: 'v',
    mime: 'image/webp',
    width: 640,
    height: 480,
  }
  const withImages = { ...message, parts: [{ text: '[图片]' }, image], attachments: [attachment] }
  expect(parseMessage(withImages, 'message')).toEqual(withImages)
  expect(parseSendRequest({ message: withImages }, 'request').message).toEqual(withImages)
  expect(parseMessage({ ...message, attachments: [] }, 'message')).toEqual({
    ...message,
    attachments: [],
  })
  for (const [value, expected] of [
    [{ ...message, attachments: 'x' }, 'message.attachments'],
    [
      { ...message, attachments: [{ mime: 'image/gif', data: 'aGVsbG8=' }] },
      'message.attachments[0].mime',
    ],
    [{ ...message, attachments: [{ mime: 'image/png', data: '!' }] }, 'message.attachments[0].data'],
    [{ ...message, parts: [{ ...image, mime: 'image/gif' }] }, 'message.parts[0].mime'],
    [{ ...message, parts: [{ ...image, width: 0 }] }, 'message.parts[0].width'],
  ])
    expect(path(() => parseMessage(value, 'message'))).toBe(expected)
})
