import {
  base64,
  content,
  flag,
  InvalidField,
  instant,
  integer,
  list,
  object,
  oneOf,
  optional,
  struct,
  text,
  union,
  type Check,
  type JsonObject,
  type Shape,
} from './schema.js'

export const PROTOCOL_VERSION = '1.0'

const finals = [
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_REJECTED',
] as const
const waits = ['TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_AUTH_REQUIRED'] as const
const states = ['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING', ...finals, ...waits] as const
export type TaskState = (typeof states)[number]
export const terminal = (state: string) => (finals as readonly string[]).includes(state)
export const interrupted = (state: string) => (waits as readonly string[]).includes(state)

const imageMimes = ['image/png', 'image/jpeg', 'image/webp'] as const
type Common = { metadata?: JsonObject; filename?: string; mediaType?: string }
export type ImagePart = {
  type: 'x-image'
  id: string
  key: string
  iv: string
  mime: (typeof imageMimes)[number]
  width: number
  height: number
}
export type Attachment = { mime: (typeof imageMimes)[number]; data: string }
export type Part = Common &
  ({ text: string } | { raw: string } | { url: string } | { data: unknown } | ImagePart)
const common = object({
  metadata: optional(struct),
  filename: optional(text),
  mediaType: optional(text),
})
const payloads: Record<string, Check<unknown>> = {
  text: content,
  raw: base64,
  url: text,
  data: (value) => value,
}
const imagePart = object({
  type: oneOf(['x-image']),
  id: text,
  key: text,
  iv: text,
  mime: oneOf(imageMimes),
  width: integer(1, 8192),
  height: integer(1, 8192),
})
// Presence selects the variant. An empty text and a null data value are both legal content.
const part: Check<Part> = (value, path) => {
  const source = struct(value, path)
  if (source.type === 'x-image') return imagePart(source, path) as Part
  const present = Object.keys(payloads).filter((key) => source[key] !== undefined)
  const key = present[0]
  if (key === undefined || present.length > 1) throw new InvalidField(path)
  return {
    [key]: payloads[key]!(source[key], path + '.' + key),
    ...common(source, path),
  } as Part
}

const strings = optional(list(text))
const Message = {
  messageId: text,
  contextId: optional(text),
  taskId: optional(text),
  role: oneOf(['ROLE_USER', 'ROLE_AGENT']),
  parts: list(part, 1),
  metadata: optional(struct),
  extensions: strings,
  referenceTaskIds: strings,
}
const message = object(Message)
const attachment = object({ mime: oneOf(imageMimes), data: base64 })
type ParsedMessage = ReturnType<typeof message> & {
  attachments?: ReturnType<typeof attachment>[]
}
const attachedMessage: Check<ParsedMessage> = (value, path) => {
  const parsed = message(value, path)
  const source = struct(value, path)
  if (source.attachments === undefined) return parsed
  return {
    ...parsed,
    attachments: list(attachment)(source.attachments, path + '.attachments'),
  }
}
const TaskStatus = {
  state: oneOf(states),
  message: optional(attachedMessage),
  timestamp: optional(instant),
}
const Artifact = {
  artifactId: text,
  name: optional(text),
  description: optional(text),
  parts: list(part, 1),
  metadata: optional(struct),
  extensions: strings,
}
const Task = {
  id: text,
  contextId: optional(text),
  status: object(TaskStatus),
  artifacts: optional(list(object(Artifact))),
  history: optional(list(attachedMessage)),
  metadata: optional(struct),
}
const TaskStatusUpdateEvent = {
  taskId: text,
  contextId: text,
  status: object(TaskStatus),
  metadata: optional(struct),
}
const TaskArtifactUpdateEvent = {
  taskId: text,
  contextId: text,
  artifact: object(Artifact),
  append: optional(flag),
  lastChunk: optional(flag),
  metadata: optional(struct),
}
const tenant = optional(text)
const historyLength = optional(integer(0))
const SendMessageRequest = {
  tenant,
  message: attachedMessage,
  configuration: optional(
    object({
      acceptedOutputModes: strings,
      taskPushNotificationConfig: optional(struct),
      historyLength,
      returnImmediately: optional(flag),
    }),
  ),
  metadata: optional(struct),
}
const ListTasksRequest = {
  tenant,
  contextId: optional(text),
  status: optional(oneOf(states)),
  pageSize: optional(integer(1, 100)),
  pageToken: optional(text),
  historyLength,
  statusTimestampAfter: optional(instant),
  includeArtifacts: optional(flag),
}
const GetTaskRequest = { tenant, id: text, historyLength }
const CancelTaskRequest = { tenant, id: text, metadata: optional(struct) }
const SubscribeToTaskRequest = { tenant, id: text }

const AgentInterface = { url: text, protocolBinding: text, tenant, protocolVersion: text }
const AgentProvider = { url: text, organization: text }
const AgentExtension = {
  uri: optional(text),
  description: optional(text),
  required: optional(flag),
  params: optional(struct),
}
const AgentCapabilities = {
  streaming: optional(flag),
  pushNotifications: optional(flag),
  extensions: optional(list(object(AgentExtension))),
  extendedAgentCard: optional(flag),
}
const requirements = optional(list(struct))
const AgentSkill = {
  id: text,
  name: text,
  description: text,
  tags: list(text, 1),
  examples: strings,
  inputModes: strings,
  outputModes: strings,
  securityRequirements: requirements,
}
const AgentCardSignature = { protected: text, signature: text, header: optional(struct) }
const AgentCard = {
  name: text,
  description: text,
  supportedInterfaces: list(object(AgentInterface), 1),
  provider: optional(object(AgentProvider)),
  version: text,
  documentationUrl: optional(text),
  capabilities: object(AgentCapabilities),
  securitySchemes: optional(struct),
  securityRequirements: requirements,
  defaultInputModes: list(text, 1),
  defaultOutputModes: list(text, 1),
  skills: list(object(AgentSkill), 1),
  signatures: optional(list(object(AgentCardSignature))),
  iconUrl: optional(text),
}

/** Compared field by field with the official protobuf definition in the unit suite. */
export const shapes: Record<string, Shape> = {
  Task,
  TaskStatus,
  Message,
  Artifact,
  TaskStatusUpdateEvent,
  TaskArtifactUpdateEvent,
  SendMessageRequest,
  ListTasksRequest,
  GetTaskRequest,
  CancelTaskRequest,
  SubscribeToTaskRequest,
  AgentCard,
  AgentInterface,
  AgentProvider,
  AgentCapabilities,
  AgentExtension,
  AgentSkill,
  AgentCardSignature,
}

export const parseMessage = attachedMessage
export const parseTask = object(Task)
export const parseSendRequest = object(SendMessageRequest)
export const parseListRequest = object(ListTasksRequest)
export const parseGetRequest = object(GetTaskRequest)
export const parseCancelRequest = object(CancelTaskRequest)
export const parseSubscribeRequest = object(SubscribeToTaskRequest)
export const parseAgentCard = object(AgentCard)
export const parseSendResponse = union({
  task: optional(parseTask),
  message: optional(attachedMessage),
})
export const parseStreamResponse = union({
  task: optional(parseTask),
  message: optional(attachedMessage),
  statusUpdate: optional(object(TaskStatusUpdateEvent)),
  artifactUpdate: optional(object(TaskArtifactUpdateEvent)),
})
export const parseListResponse = object({
  tasks: list(parseTask),
  nextPageToken: content,
  pageSize: integer(0),
  totalSize: integer(0),
})

export type Message = ReturnType<typeof parseMessage>
export type Task = ReturnType<typeof parseTask>
export type Artifact = NonNullable<Task['artifacts']>[number]
export type AgentCard = ReturnType<typeof parseAgentCard>
export type SendRequest = ReturnType<typeof parseSendRequest>
export type ListRequest = ReturnType<typeof parseListRequest>
export type GetRequest = ReturnType<typeof parseGetRequest>
export type ListResponse = ReturnType<typeof parseListResponse>
export type SendResponse = ReturnType<typeof parseSendResponse>
export type StreamResponse = ReturnType<typeof parseStreamResponse>
