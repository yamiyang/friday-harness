import type { ModelEvent } from '@friday/protocol'

/**
 * Everything a client can display during a turn. A `system` event is written by the
 * agent's host, not by the model, and is never part of the answer.
 */
export type AgentEvent = ModelEvent | { type: 'system'; text: string }

/** Pick the wording that matches the language of the user's request. */
export function localize(request: string, chinese: string, english: string) {
  return /\p{Script=Han}/u.test(request) ? chinese : english
}

const failures: Record<string, [chinese: string, english: string]> = {
  denied: ['已拒绝此操作。', 'The action was declined.'],
  step_limit_reached: [
    '本轮达到步数上限，回答在完成前停止。',
    'This turn reached its step limit before finishing.',
  ],
  turn_timeout: [
    '本轮已达到时间上限，回答在完成前停止。',
    'This turn reached its time limit before finishing.',
  ],
  output_limit: ['输出超过上限，已停止。', 'The output passed its limit and was stopped.'],
  budget_exhausted: [
    '本轮输出 token 预算已用完，回答在完成前停止。',
    'This turn used its output token budget before finishing.',
  ],
  CONTEXT_LIMIT: [
    '上下文已满，本轮已停止。请缩短消息或新建对话。',
    'The message does not fit in the context. Shorten it or start a new conversation.',
  ],
  auth: [
    '模型服务认证失败，请检查 API Key 和模型访问权限。',
    'The model service rejected the credentials. Check the API key and model access.',
  ],
  limited: [
    '模型服务已限流或额度不足，请检查用量并稍后重试。',
    'The model service is rate limited or out of quota. Check usage and try again later.',
  ],
  timeout: [
    '模型服务响应超时，请稍后重试。',
    'The model service took too long to respond. Try again later.',
  ],
  unavailable: [
    '模型服务暂时不可用，请稍后重试。',
    'The model service is unavailable. Try again later.',
  ],
  invalid_response: [
    '模型服务返回了无法解析的内容，请检查接口是否兼容 OpenAI 协议。',
    'The model service returned an unreadable response. Check that it is OpenAI compatible.',
  ],
  transport_error: [
    '无法连接模型服务，请检查 Base URL 和运行 Agent 的机器的网络。',
    'Could not reach the model service. Check the base URL and the network of this machine.',
  ],
  rejected: [
    '模型服务拒绝了请求，请检查 Base URL、模型名称和输入内容。',
    'The model service rejected the request. Check the base URL, model name and input.',
  ],
}
const statuses: Record<string, string> = {
  http_401: 'auth',
  http_403: 'auth',
  http_408: 'timeout',
  http_429: 'limited',
  http_504: 'timeout',
}

/**
 * Explain a failed run or model error to the user. Set `acted` when a tool with side
 * effects may have run, so the reader checks the result before trying again.
 */
export function explainFailure(code: string, request: string, acted = false) {
  const kind =
    statuses[code] ??
    (code.startsWith('http_5') ? 'unavailable' : code.startsWith('http_') ? 'rejected' : code)
  const [chinese, english] = Object.hasOwn(failures, kind)
    ? failures[kind]!
    : ['本轮执行失败。', 'This turn failed.']
  const text = localize(request, chinese!, english!)
  if (!acted) return text
  return (
    text +
    localize(
      request,
      '操作可能已执行。请先检查结果。',
      ' An action may have completed. Check the result first.',
    )
  )
}
