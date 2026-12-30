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
  context: number
}
export type Tool = {
  name: string
  description?: string
  fields: string[]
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
export type Action = { providerCallId?: string; name: string; args: Record<string, string> }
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
  | { type: 'observed'; id: string; attempt: number; result: string }
  | { type: 'start'; user: string; manifest: Manifest; limits: Limits }
  | { type: 'error'; id: string; attempt: number; reason: string }
  | { type: 'claim' }
  | { type: 'result'; id: string; attempt: number; reply: Reply; usage: number }
export type Status =
  | 'paused'
  | 'cancelled'
  | 'needs_reconciliation'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
export type History = { action: Action; result: string }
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
export interface ModelInput {
  id: string
  user: string
  tools: string[]
  history: History[]
  prompt: string
  maxOutput: number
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

export type Turn = { user: string; assistant: string }
export type ChatInput = ModelInput & {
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
export type BodyEvent = { executionId: string } & (
  | { type: 'progress'; message: string }
  | { type: 'completed'; result: string }
  | { type: 'failed'; retryable: boolean }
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
