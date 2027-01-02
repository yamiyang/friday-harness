export interface Scope {
  tenant: string
  workspace: string
  principal: string
  session: string
  run: string
}
export function scopeKey(s: Scope) {
  const parts = [s.tenant, s.workspace, s.principal, s.session, s.run]
  if (!parts.every((x) => typeof x === 'string' && x.trim().length > 0))
    throw Error('INVALID_SCOPE')
  return JSON.stringify(parts)
}
export type Limits = {
  steps: number
  tokens: number
  reserve: number
  retries: number
  /** Retries for a model reply that could not be parsed. Unlimited when omitted. */
  responseRetries?: number
  /** Retries for model request timeouts and pre-response transport errors. Defaults to 2. */
  timeoutRetries?: number
  context: number
}
export type Tool = {
  name: string
  description?: string
  fields: string[]
  /** Subset of fields that callers may omit. */
  optional?: string[]
  write: boolean
  approval: boolean
}
export type Skill = { name: string; description: string }
export type Manifest = {
  digest: string
  versions: Record<string, string>
  tools: Tool[]
  skills: Skill[]
}
export type Action = {
  providerCallId?: string
  name: string
  args: Record<string, string>
  /** Set by a provider when the model sent arguments that were not a JSON object. */
  invalid?: true
}
export const BODY_FILE_TOOLS = [
  'fs.read',
  'fs.write',
  'fs.edit',
  'fs.apply_patch',
  'fs.grep',
  'fs.glob',
  'fs.list',
] as const
export const BODY_TOOLS = [...BODY_FILE_TOOLS, 'sandbox.exec'] as const
export type BodyToolName = (typeof BODY_TOOLS)[number]
export const bodyTools = (exec: boolean): BodyToolName[] =>
  exec ? [...BODY_TOOLS] : [...BODY_FILE_TOOLS]
export type Reply = { kind: 'tool'; action: Action } | { kind: 'text'; text: string }
export type Effect = { id: string; attempt: number; started: boolean } & (
  | { kind: 'model' }
  | { kind: 'tool'; action: Action; write: boolean }
)
export type Command =
  | { type: 'approve' | 'deny'; id: string; action: Action }
  | { type: 'pause' | 'resume' | 'cancel' }
  | { type: 'blocked'; reason: string }
  | { type: 'reconcile'; id: string; result: string }
  | { type: 'observed'; id: string; attempt: number; result: string; failed?: true }
  | { type: 'start'; user: string; manifest: Manifest; limits: Limits }
  | { type: 'error'; id: string; attempt: number; reason: string }
  | { type: 'claim' }
  | { type: 'spend'; usage: number }
  | { type: 'result'; id: string; attempt: number; reply: Reply; usage: number }
export type Status =
  | 'paused'
  | 'cancelled'
  | 'needs_reconciliation'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
export type History = { action: Action; result: string; failed?: true }
export interface State {
  cancelRequested: boolean
  approval: Action | null
  status: Status
  user: string
  limits: Limits
  manifest: Manifest
  step: number
  used: number
  reserved: number
  pending: Effect | null
  output: string
  history: History[]
}
export interface Fact {
  name: string
  changes: Partial<State>
}
export interface RunEvent {
  version: 1
  scope: Scope
  seq: number
  id: string
  cause: string
  time: number
  fact: Fact
}
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp'
export interface ImageAttachment {
  mime: ImageMime
  /** Plain base64 data without a `data:` URL prefix. */
  data: string
}
export interface ModelInput {
  id: string
  user: string
  tools: string[]
  history: History[]
  prompt: string
  maxOutput: number
  /** Images attached to the current user message. */
  images?: ImageAttachment[]
}
export type Response =
  | { reply: Reply; usage: number }
  | { error: 'timeout' | 'rate_limit' | 'interrupted' }
import { createHash } from 'node:crypto'
export type Resource = { key: string; version: string } & (
  | { kind: 'skill'; skill: Skill & { body: string }; refs: Record<string, string> }
  | { kind: 'server'; tools: Tool[] }
)
export type Layer = { tenant?: string; workspace?: string }
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export type Turn = { user: string; assistant: string; images?: ImageAttachment[] }
/** Context units charged for one image instead of its base64 text. */
export const IMAGE_UNITS = 1024
export function turnUnits(turn: Turn) {
  return (
    JSON.stringify({ user: turn.user, assistant: turn.assistant }).length +
    (turn.images?.length ?? 0) * IMAGE_UNITS
  )
}
export type ChatInput = ModelInput & {
  /** Set on host requests that condense history. Their text is never shown to the user. */
  purpose?: 'compaction'
  reasoningEffort?: 'low' | 'medium' | 'high'
  context?: string
  system?: string
  definitions: Tool[]
  previous?: Turn[]
}
export type ModelEvent =
  | { type: 'reasoning.delta'; text: string }
  | { type: 'text.delta'; text: string }
  | { type: 'tool.delta'; fragment: string }
  | { type: 'usage'; input: number; output: number }
  | { type: 'completed'; reply: Reply; usage: number }
  | { type: 'error'; code: string; retryable: boolean }

export interface ModelProvider {
  generate(input: ChatInput, options: { signal: AbortSignal }): AsyncIterable<ModelEvent>
}

// Only this serializable envelope crosses the Body boundary. The signal stays local.
export interface BodyRequest {
  version: 1
  scope: Scope
  bodyId: string
  manifestDigest: string
  operationId: string
  executionId: string
  attempt: number
  action: Action
}
const toolErrors = {
  INVALID_ARGUMENTS: 'Check the tool schema and correct the arguments. The tool did not run.',
  UNKNOWN_TOOL:
    'The requested tool is not available. Use only the supplied tools. The tool did not run.',
  INVALID_PATH:
    'File tools accept only relative paths inside the allowed workspace directory. The tool did not run.',
  NOT_FOUND: 'No matching item was found. Check the reference or use a different source.',
  UNAVAILABLE:
    'The requested resource is unavailable. Use another permitted source or answer without it.',
  CONFLICT: 'The operation was not applied. Check the current state before proposing a change.',
  OUTCOME_UNKNOWN:
    'The tool stopped without a result. It may have run fully, partly or not at all. Check the current state before you repeat it.',
  TOOL_FAILED:
    'The tool failed. No result is available. Try a different approach or explain the limitation.',
}
export type ToolErrorCode = keyof typeof toolErrors

// A trusted adapter may signal a known rejection. Never attach provider data or stack traces.
export class ToolFailure extends Error {
  constructor(readonly code: ToolErrorCode) {
    super(code)
  }
}
export function toolError(code: ToolErrorCode = 'TOOL_FAILED') {
  const safe = typeof code === 'string' && Object.hasOwn(toolErrors, code) ? code : 'TOOL_FAILED'
  return JSON.stringify({ ok: false, error: { code: safe, message: toolErrors[safe] } })
}
export type BodyEvent = { executionId: string } & (
  | { type: 'progress'; message: string }
  | { type: 'completed'; result: string }
  | { type: 'failed'; retryable: boolean; outcome?: 'not_applied'; code?: ToolErrorCode }
)
export type BodyStatus = { executionId: string } & (
  | { status: 'unknown' | 'running' | 'cancelled' | 'failed' }
  | { status: 'completed'; result: string }
)
export interface Body {
  readonly revision?: number
  readonly id: string
  capabilities(scope: Scope): Promise<readonly string[]>
  execute(request: BodyRequest, signal: AbortSignal): AsyncIterable<BodyEvent>
  cancel(executionId: string): Promise<void>
  inspect(executionId: string): Promise<BodyStatus>
}
