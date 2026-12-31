const codes = {
  PARSE_ERROR: [-32700, 'Invalid JSON payload'],
  INVALID_REQUEST: [-32600, 'Request payload validation error'],
  METHOD_NOT_FOUND: [-32601, 'Method not found'],
  INVALID_PARAMS: [-32602, 'Invalid parameters'],
  INTERNAL_ERROR: [-32603, 'Internal error'],
  TASK_NOT_FOUND: [-32001, 'Task not found'],
  TASK_NOT_CANCELABLE: [-32002, 'Task cannot be canceled in its current state'],
  PUSH_NOTIFICATION_NOT_SUPPORTED: [-32003, 'Push notifications are not supported'],
  UNSUPPORTED_OPERATION: [-32004, 'This operation is not supported'],
  CONTENT_TYPE_NOT_SUPPORTED: [-32005, 'Content type is not supported'],
  INVALID_AGENT_RESPONSE: [-32006, 'Agent returned an invalid response'],
  EXTENDED_AGENT_CARD_NOT_CONFIGURED: [-32007, 'Extended agent card is not configured'],
  EXTENSION_SUPPORT_REQUIRED: [-32008, 'A required extension was not declared'],
  VERSION_NOT_SUPPORTED: [-32009, 'Protocol version is not supported'],
} as const
export type Reason = keyof typeof codes

export class A2AError extends Error {
  readonly code: number
  constructor(
    readonly reason: Reason,
    readonly metadata?: Record<string, string>,
  ) {
    super(codes[reason][1])
    this.code = codes[reason][0]
  }
}

/** Keep the code of a peer error and drop its text, which is untrusted input. */
export function peerError(code: number): A2AError {
  const known = Object.entries(codes).find(([, [value]]) => value === code)
  return known
    ? new A2AError(known[0] as Reason)
    : new A2AError('INTERNAL_ERROR', { code: String(code) })
}
