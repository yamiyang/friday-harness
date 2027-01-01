import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }

const routes: Record<string, [string, string, string]> = {
  init: ['', 'Create the model profile without a key.', ''],
  doctor: [
    '[--model ID] [--json | --verbose]',
    'Probe the configured model without tools.',
    'model json verbose',
  ],
  run: [
    '<prompt> [options]',
    'Run one task. Use -- before a prompt beginning with a dash.',
    'body local no-body ssh docker remote trust model json verbose',
  ],
  chat: [
    '[options]',
    'Open an interactive session. Type /exit to quit.',
    'body local no-body ssh docker remote trust model verbose',
  ],
  worker: ['', 'Serve a private Docker workspace on loopback.', ''],
  'body add': [
    '<name> --ssh <target> | --docker [--image ID]',
    'Save a target without connecting or selecting it.',
    'ssh docker image json',
  ],
  'body list': ['', 'List built-in and saved targets.', 'json'],
  'body show': ['[name]', 'Inspect the selected or named target.', 'json'],
  'body use': ['<name>', 'Select a default for run and chat.', 'json'],
  'body mode': [
    '[none | private | shared | borrowed --hours N] [--being NAME [--body NAME]]',
    'Show or save how you lend LocalBody to Friday Harness, or any Body to one Being.',
    'being body hours json',
  ],
  'body remove': ['<name>', 'Delete an inactive saved target.', 'json'],
}
const flags: Record<string, string> = {
  body: '--body NAME     Select a built-in or saved Body for this call.',
  ssh: '--ssh TARGET    Use an OpenSSH host alias or user@host.',
  'no-body': '--no-body       Chat without a workspace or terminal.',
  local: '--local         Use the current project directory (default).',
  docker: '--docker        Use local Docker.',
  remote: '--remote        Use the configured HTTP worker.',
  image: '--image ID      Pin a local sha256 image ID on the Docker host.',
  model: '--model ID      Override the configured model.',
  trust: '--trust         Skip all confirmations for this invocation, including shell commands.',
  being: '--being NAME    Choose a Being by its exact name instead of Friday Harness.',
  hours: '--hours N       Lease length for borrowed access, from 1 to 720.',
  json: '--json          Print one JSON value. Deny sensitive actions unless trusted.',
  verbose: '--verbose       Send diagnostics to stderr. Show longer tool previews on a TTY.',
}
function usage(key: string) {
  const route = routes[key]
  if (route) {
    const [syntax, text, options] = route
    return [
      'Usage: friday ' + key + ' ' + syntax,
      text,
      ...options
        .split(' ')
        .filter(Boolean)
        .map((name) => flags[name]),
      '',
    ].join('\n')
  }
  const list = Object.entries(routes)
    .filter(([k]) => !key || k.startsWith('body '))
    .map(([k, [, text]]) => '  friday ' + k.padEnd(14) + text)
  return [
    'Usage: friday ' + (key ? 'body ' : '') + '<command> [options]',
    ...list,
    'Friday Harness uses LocalBody in the current directory by default. Both command names share settings.',
    'Aliases include fridai init, fridai doctor, fridai run and fridai chat.',
    'Use friday help <command>, -h or --help. Use -V or --version for the version.',
    'Model calls can incur charges. Routine edits and simple inspections like ls, pwd and git status run automatically. Other commands prompt by default.',
    '',
  ].join('\n')
}
export function parse(argv: string[]) {
  const {
    values: v,
    positionals: p,
    tokens,
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    tokens: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'V' },
      model: { type: 'string' },
      verbose: { type: 'boolean' },
      json: { type: 'boolean' },
      body: { type: 'string' },
      trust: { type: 'boolean' },
      'no-body': { type: 'boolean' },
      local: { type: 'boolean' },
      docker: { type: 'boolean' },
      ssh: { type: 'string' },
      remote: { type: 'boolean' },
      image: { type: 'string' },
      hours: { type: 'string' },
      being: { type: 'string' },
    },
  })
  const keys = Object.keys(v)
  if (tokens.filter((t) => t.kind === 'option').length !== keys.length) throw Error()
  if (v.version) {
    if (argv.length !== 1) throw Error()
    return { helpText: pkg.version + '\n' } as const
  }
  const named = p[0] === 'help'
  if (named) p.shift()
  const command = p[0] ?? ''
  const group = command === 'body'
  const key = group ? p.slice(0, 2).join(' ') : command
  if (named || v.help || (!p.length && !keys.length) || (key === 'body' && !keys.length)) {
    if (
      p.length > (group ? 2 : 1) ||
      keys.some((k) => k !== 'help') ||
      (key !== '' && key !== 'body' && !Object.hasOwn(routes, key))
    )
      throw Error()
    return { helpText: usage(key) } as const
  }
  if (!Object.hasOwn(routes, key)) throw Error()
  const options = routes[key]![2].split(' ')
  const operands = p.slice(group ? 2 : 1)
  const count = command === 'run' || (group && key !== 'body list') ? 1 : 0
  const selectors = [v['no-body'], v.body, v.local, v.ssh, v.docker, v.remote].filter(
    (x) => x !== undefined,
  )
  if (
    keys.some((k) => !options.includes(k)) ||
    (v.json && v.verbose) ||
    (v['no-body'] && v.trust) ||
    selectors.length > 1 ||
    (key === 'body add' && selectors.length !== 1) ||
    (operands.length !== count &&
      !(['body show', 'body mode'].includes(key) && !operands.length)) ||
    operands.some((x) => !x.trim()) ||
    Object.values(v).some((x) => typeof x === 'string' && !x.trim())
  )
    throw Error()
  return { command, key, prompt: operands[0], ...v }
}
