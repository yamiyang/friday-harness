import type { ConsoleIO } from './commands.js'
import type { parse } from './syntax.js'
import { sshTarget } from '@friday/body'

export type Target = {
  name: string
  type: 'local' | 'docker' | 'ssh' | 'remote'
  target?: string
  image?: string
}
const builtins: Target[] = [
  { name: 'local', type: 'local' },
  { name: 'docker', type: 'docker' },
  { name: 'remote', type: 'remote' },
]
export class BodyError extends Error {}
function validate(entry: Target) {
  const { name, type, target, image } = entry
  if (
    typeof name !== 'string' ||
    name === 'mock' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) ||
    builtins.some((b) => b.name === name) ||
    !['ssh', 'docker'].includes(type) ||
    Object.keys(entry).some((k) => !['name', 'type', 'target', 'image'].includes(k)) ||
    (type === 'ssh' ? !sshTarget(target) : target !== undefined) ||
    (image !== undefined && (typeof image !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(image)))
  )
    throw new BodyError('INVALID_BODY')
}
type Args = Exclude<ReturnType<typeof parse>, { helpText: string }>
export function registry(io: ConsoleIO, args: Args) {
  const raw = io.readBodies?.()
  let entries: Target[] = []
  let selected = 'local'
  if (raw !== undefined) {
    try {
      const saved = JSON.parse(raw)
      if (saved.version !== 1 || !Array.isArray(saved.entries)) throw Error()
      entries = saved.entries
      entries.forEach(validate)
      selected = saved.selected === 'mock' ? 'local' : saved.selected
      if (
        new Set(entries.map((e) => e.name)).size !== entries.length ||
        ![...builtins, ...entries].some((t) => t.name === selected)
      )
        throw Error()
    } catch {
      throw new BodyError('INVALID_REGISTRY')
    }
  }
  const all = [...builtins, ...entries]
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
      validate(item)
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
      if (builtins.includes(item)) throw new BodyError('BUILTIN_BODY')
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
