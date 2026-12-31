import type { ConsoleIO } from './commands.js'
import type { parse } from './syntax.js'
import {
  BodyError,
  builtinBodies,
  parseRegistry,
  sshTarget,
  validateBody,
  type BodyTarget as Target,
} from '@friday/body'

export { BodyError, type Target }
type Args = Exclude<ReturnType<typeof parse>, { helpText: string }>
export function registry(io: ConsoleIO, args: Args) {
  let { entries, selected } = parseRegistry(io.readBodies?.())
  const all = [...builtinBodies, ...entries]
  function find(name: string) {
    const target = all.find((t) => t.name === name)
    if (!target) throw new BodyError('BODY_NOT_FOUND')
    return target
  }
  function save() {
    io.saveBodies!(JSON.stringify({ version: 1, selected, entries }, null, 2) + '\n')
  }
  function show(items: Target[], list = false) {
    const rows = items.map((item) => ({ ...item, active: item.name === selected }))
    io.write(
      (args.json
        ? JSON.stringify(list ? rows : rows[0])
        : rows
            .map((row) =>
              [row.active ? '*' : '-', row.name, row.type, row.target, row.image]
                .filter(Boolean)
                .join(' '),
            )
            .join('\n')) + '\n',
    )
  }
  function manage() {
    const name = args.prompt ?? selected
    if (args.key === 'body list') return show(all, true)
    if (args.key === 'body add') {
      const item: Target = {
        name,
        type: args.docker ? 'docker' : 'ssh',
        target: args.ssh,
        image: args.image,
      }
      validateBody(item)
      if (entries.some((e) => e.name === name)) throw new BodyError('BODY_EXISTS')
      entries.push(item)
      save()
      return show([item])
    }
    const item = find(name)
    if (args.key === 'body use') {
      selected = name
      save()
    }
    if (args.key === 'body remove') {
      if (builtinBodies.includes(item)) throw new BodyError('BUILTIN_BODY')
      if (selected === name) throw new BodyError('BODY_IN_USE')
      entries = entries.filter((t) => t !== item)
      save()
    }
    show([item])
  }
  function resolve(): Target {
    if (args.ssh) {
      if (!sshTarget(args.ssh)) throw new BodyError('INVALID_BODY')
      return { type: 'ssh', name: args.ssh, target: args.ssh }
    }
    return find(
      args.local
        ? 'local'
        : args.docker
          ? 'docker'
          : args.remote
            ? 'remote'
            : (args.body ?? selected),
    )
  }
  return { manage, resolve }
}
