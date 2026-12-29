import { inspection } from '@friday/body'
import type { ModelEvent } from '@friday/protocol'
import type { ConsoleIO } from './commands.js'

export function display(io: ConsoleIO, quiet: boolean, verbose: boolean) {
  const interactive = io.interactive && !quiet
  const color = interactive && !io.env.NO_COLOR && io.env.TERM !== 'dumb'
  const paint = (code: number, label: string) =>
    color ? '\x1b[' + code + 'm' + label + '\x1b[0m' : label
  let answering = false
  return {
    onModelStart() {
      answering = false
      if (interactive) io.error(paint(35, '✦ Thinking…') + '\n')
    },
    onEvent(event: ModelEvent) {
      if (quiet) return
      if (event.type === 'text.delta' && event.text) {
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
    approval: (prompt: string) => paint(33, prompt),
    failure: (reason: string) => paint(31, 'FridAI failed · ' + reason) + '\n',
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
