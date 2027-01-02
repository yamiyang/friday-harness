import { inspection, needsReview } from '@friday/body'
import { stripVTControlCharacters } from 'node:util'
import type { Action } from '@friday/protocol'
import type { AgentEvent } from '@friday/agent'
import type { ConsoleIO } from './commands.js'

const indent = '  │ '
function terminalText(value: string) {
  return clean(stripVTControlCharacters(value)).replace(/[\u2028\u2029]/g, '\n')
}

function preview(value: string, verbose: boolean) {
  // These filters reduce accidental disclosure. A terminal preview is still local data.
  const safe = value
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
      '[redacted]',
    )
    .replace(
      /^.*(?:authorization|api[_-]?key|password|secret|token|cookie)["']?[ \t]*[:=].*$/gim,
      '[redacted]',
    )
  const chars = [...safe.trimEnd()]
  const maxChars = verbose ? 4096 : 1200
  const maxLines = verbose ? 40 : 8
  const lines = chars.slice(0, maxChars).join('').split('\n')
  const clipped = chars.length > maxChars || lines.length > maxLines
  return (
    lines
      .slice(0, maxLines)
      .map((line) => indent + line + '\n')
      .join('') + (clipped ? indent + '… truncated\n' : '')
  )
}

function observation(action: Action, result: string) {
  if (action.name === 'sandbox.exec') {
    const match = /(?:^|\n)(exit=(\d+))$/.exec(result)
    if (match)
      return { title: match[1]!, body: result.slice(0, match.index), failed: match[2] !== '0' }
  } else {
    if (
      /^(NOT_FOUND|ACCESS_DENIED|INVALID_PATH|WRITE_FAILED|NO_MATCH|AMBIGUOUS_MATCH|INVALID_PATCH|PATCH_FAILED|NOT_A_DIRECTORY)$/.test(
        result,
      )
    )
      return { title: result, body: '', failed: true }
    if (action.name === 'fs.read' && needsReview(action))
      return { title: 'fs.read (sensitive content hidden)', body: '', failed: false }
    if (
      ['fs.write', 'fs.edit', 'fs.apply_patch'].includes(action.name) &&
      /^(written|edited|patched)(:\d+)?$/.test(result)
    )
      return { title: result, body: '', failed: false }
  }
  return { title: action.name, body: result || '(empty)', failed: false }
}

export function display(io: ConsoleIO, quiet: boolean, verbose: boolean, apiKey: string) {
  const interactive = io.interactive && !quiet
  const color = interactive && !io.env.NO_COLOR && io.env.TERM !== 'dumb'
  const paint = (code: number, label: string) =>
    color ? '\x1b[' + code + 'm' + label + '\x1b[0m' : label
  const keys = [apiKey, io.env.FRIDAY_API_KEY, io.env.FRIDAY_BODY_TOKEN].filter(
    (key): key is string => Boolean(key),
  )
  function redact(value: string) {
    for (const key of keys) value = value.replaceAll(key, '[redacted]')
    return value
  }
  let answering = false
  let progressOpen = false
  let pending = ''
  function progress(value: string) {
    if (!value) return
    const prefix = progressOpen ? '' : indent
    io.error(paint(35, prefix + value.replace(/\n(?!$)/g, '\n' + indent)))
    progressOpen = !value.endsWith('\n')
  }
  function fragment(value: string) {
    const chunk = redact(pending + terminalText(value))
    pending = ''
    // Keep only the suffix that might become a credential in the next frame.
    for (const key of keys) {
      for (let n = Math.min(key.length - 1, chunk.length); n > pending.length; n--) {
        if (chunk.endsWith(key.slice(0, n))) {
          pending = chunk.slice(-n)
          break
        }
      }
    }
    progress(chunk.slice(0, chunk.length - pending.length))
  }
  function endProgress() {
    progress(pending)
    pending = ''
    if (progressOpen) io.error('\n')
    progressOpen = false
  }
  return {
    onModelStart() {
      endProgress()
      answering = false
      if (interactive) io.error(paint(35, '✦ Thinking…') + '\n')
    },
    onEvent(event: AgentEvent) {
      if (quiet) return
      if (event.type === 'system') {
        progress(terminalText(event.text))
        return
      }
      if (event.type === 'reasoning.delta' && interactive) {
        if (answering) {
          io.error('\n' + paint(35, '✦ Thinking…') + '\n')
          answering = false
        }
        fragment(event.text)
        return
      }
      if (event.type === 'completed' || event.type === 'error') endProgress()
      if (event.type === 'text.delta' && event.text) {
        endProgress()
        if (interactive && !answering) io.error(paint(32, '● Friday') + '  ')
        answering = true
        io.write(clean(event.text))
      }
      if ((interactive || verbose) && event.type === 'completed' && event.reply.kind === 'tool') {
        const { name, args } = event.reply.action
        // Show routine inspections, but leave arbitrary command strings and file data out of logs.
        const value =
          name === 'sandbox.exec' && typeof args.command === 'string' && inspection(args.command)
            ? args.command
            : args.path
        const detail = typeof value === 'string' ? '(' + visible(value) + ')' : ''
        const prefix = interactive && answering ? '\n' : ''
        io.error(prefix + paint(36, '↳ Tool') + '  ' + name + detail + '\n')
      }
    },
    onToolResult(action: Action, result: string, rejected?: true) {
      if (!interactive) return
      const { title, body, failed } = rejected
        ? { title: action.name, body: terminalText(result), failed: true }
        : observation(action, terminalText(result))
      io.error(
        paint(failed ? 31 : 36, '↳ Result') +
          '  ' +
          title +
          '\n' +
          (body ? preview(redact(body), verbose) : ''),
      )
    },
    approval: (prompt: string) => paint(33, prompt),
    failure: (reason: string, steps: number) => {
      const messages: Record<string, string> = {
        step_limit_reached:
          'Step limit reached (' + steps + ' steps). The agent stopped before finishing.',
        turn_timeout: 'Time limit reached. The agent stopped before finishing.',
        output_limit: 'The model wrote too much in one response and was stopped.',
        CONTEXT_LIMIT: 'The request does not fit in the context. Shorten it and try again.',
        budget_exhausted: 'Output token budget exhausted before the agent finished.',
      }
      return paint(31, 'Friday Harness failed · ' + (messages[reason] ?? reason)) + '\n'
    },
  }
}

export const clean = (value: string) =>
  value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')

export function visible(value: unknown) {
  return JSON.stringify(value).replace(
    /[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}
