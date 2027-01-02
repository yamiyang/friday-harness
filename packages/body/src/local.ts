import { unusable, valid } from './docker.js'
import { outputs } from './output.js'
import { runCommand } from './shell.js'
import {
  MAX_FILE,
  MAX_READ,
  applyPatch,
  clipText,
  editText,
  globRegExp,
  numberedRange,
  parsePatch,
} from './text.js'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs'
import { join, dirname } from 'node:path'
import type { Action, Body, BodyRequest, BodyEvent, Scope } from '@friday/protocol'
import { bindingKey, operations, type Binding } from './worker.js'

const sensitive = /^(?:\.|id_(?:rsa|ed25519|ecdsa|dsa)$|.*\.(?:pem|key|p12|pfx)$)/i
const metadata = (path: string) => lstatSync(path, { throwIfNoEntry: false })
function same(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino
}

// Reject special files before opening them. Read at most one bounded text file.
function text(path: string, expected: Stats) {
  if (!expected.isFile() || expected.nlink !== 1 || expected.size > MAX_FILE) throw Error()
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!same(expected, fstatSync(fd))) throw Error()
    const data = Buffer.alloc(MAX_FILE + 1)
    const count = readSync(fd, data)
    if (count !== expected.size || data.subarray(0, count).includes(0)) throw Error()
    return new TextDecoder('utf8', { fatal: true }).decode(data.subarray(0, count))
  } finally {
    closeSync(fd)
  }
}

function readText(path: string, expected: Stats, cap: number) {
  if (!expected.isFile() || expected.nlink !== 1) throw Error()
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!same(expected, fstatSync(fd))) throw Error()
    const truncated = expected.size > cap
    const want = truncated ? cap : expected.size
    const data = Buffer.alloc(want + 1)
    let total = 0
    while (total < want) {
      const count = readSync(fd, data, total, want - total, null)
      if (count <= 0) break
      total += count
    }
    if (!truncated && total !== expected.size) throw Error()
    if (data.subarray(0, total).includes(0)) throw Error()
    const slice = data.subarray(0, total)
    if (truncated) {
      return {
        text: new TextDecoder('utf8').decode(slice).replace(/\uFFFD+$/, ''),
        truncated: true,
      }
    }
    return { text: new TextDecoder('utf8', { fatal: true }).decode(slice), truncated: false }
  } finally {
    closeSync(fd)
  }
}

function replace(path: string, content: string, existing: Stats | undefined) {
  const temp = join(dirname(path), '.friday-' + crypto.randomUUID())
  const parent = lstatSync(dirname(path))
  const fd = openSync(temp, 'wx', 0o600)
  let staged: Stats
  function owned() {
    return same(parent, lstatSync(dirname(path))) && same(staged, lstatSync(temp))
  }
  try {
    try {
      staged = fstatSync(fd)
      writeFileSync(fd, content)
      if (existing) fchmodSync(fd, existing.mode & 0o777)
    } finally {
      closeSync(fd)
    }
    const now = metadata(path)
    if (
      !owned() ||
      (existing ? !now || !same(now, existing) || now.ctimeMs !== existing.ctimeMs : now)
    )
      throw Error()
    renameSync(temp, path)
    return 'written'
  } catch {
    if (owned()) unlinkSync(temp)
    throw Error()
  }
}

type Args = Record<string, string>

export type LocalOptions = { scope: Binding; root?: string; exec?: boolean }
export class LocalBody implements Body {
  readonly id = 'local@1:' + crypto.randomUUID()
  readonly #root: string
  readonly #initial: Stats
  readonly #ops: ReturnType<typeof operations>
  readonly #closed = new AbortController()
  readonly #outputs = outputs()
  readonly #handlers: Record<string, (args: Args) => string>
  constructor({ scope, root = '.', exec = false }: LocalOptions) {
    this.#root = realpathSync(root)
    this.#initial = lstatSync(this.#root)
    if (this.#root === dirname(this.#root) || !this.#initial.isDirectory())
      throw Error('INVALID_ROOT')
    this.#handlers = {
      'fs.read': (args) => this.#read(args),
      'fs.write': (args) => this.#write(args),
      'fs.edit': (args) => this.#edit(args),
      'fs.apply_patch': (args) => this.#patch(args),
      'fs.grep': (args) => this.#grep(args),
      'fs.glob': (args) => this.#glob(args),
      'fs.list': (args) => this.#list(args),
    }
    this.#ops = operations(
      this.id,
      scope,
      {
        run: async (action, signal) => {
          if (!same(this.#initial, lstatSync(this.#root))) return 'ACCESS_DENIED'
          if (action.name === 'sandbox.exec') {
            let cwd = this.#root
            if (action.args.cwd !== undefined && action.args.cwd !== '.') {
              try {
                cwd = this.#directory(action.args.cwd)
              } catch {
                return 'ACCESS_DENIED'
              }
            }
            return runCommand(
              cwd,
              action.args.command!,
              AbortSignal.any([signal, this.#closed.signal]),
              this.#outputs,
            )
          }
          return this.#run(action)
        },
      },
      exec === true,
    )
  }
  #resolve(rel: string, createDirs: boolean) {
    const parts = rel.split('/')
    if (parts.some((part) => sensitive.test(part))) throw Error()
    const leaf = parts.pop()!
    let dir = this.#root
    for (const part of parts) {
      dir = join(dir, part)
      const parent = metadata(dir)
      if (!parent) {
        if (!createDirs) return undefined
        mkdirSync(dir, { mode: 0o700 })
      } else if (!parent.isDirectory()) throw Error()
    }
    const path = join(dir, leaf)
    return { path, old: metadata(path) }
  }
  #directory(rel: string) {
    let dir = this.#root
    for (const part of rel.split('/')) {
      dir = join(dir, part)
      const info = metadata(dir)
      if (!info || !info.isDirectory()) throw Error()
    }
    return dir
  }
  #searchRoot(path?: string) {
    if (path === undefined || path === '.') return { path: this.#root, rel: '', dir: true }
    const target = this.#resolve(path, false)
    if (!target || !target.old) return undefined
    if (target.old.isDirectory()) return { path: target.path, rel: path, dir: true }
    if (target.old.isFile() && target.old.nlink === 1)
      return { path: target.path, rel: path, dir: false }
    throw Error()
  }
  #walk(dir: string, prefix: string, files: string[]) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )
    for (const entry of entries) {
      if (entry.name === 'node_modules' || sensitive.test(entry.name)) continue
      const rel = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.isDirectory()) this.#walk(join(dir, entry.name), rel, files)
      else if (entry.isFile()) files.push(rel)
    }
  }
  #content(rel: string) {
    const path = join(this.#root, rel)
    return readText(path, metadata(path)!, MAX_READ).text
  }
  #run({ name, args }: Action) {
    try {
      return this.#handlers[name]!(args)
    } catch {
      return 'ACCESS_DENIED'
    }
  }
  #read(args: Args) {
    const target = this.#resolve(args.path!, false)
    if (!target || !target.old) return 'NOT_FOUND'
    const { text: content, truncated } = readText(target.path, target.old, MAX_READ)
    if (args.offset !== undefined || args.limit !== undefined) {
      const offset = args.offset === undefined ? 1 : Number(args.offset)
      const limit = args.limit === undefined ? 200 : Number(args.limit)
      const result = numberedRange(content, offset, limit)
      return truncated ? result + '\n[file truncated; use a smaller range]' : result
    }
    const clipped = clipText(content, MAX_FILE)
    if (content.length <= MAX_FILE) return clipped
    return clipped + '\n[truncated; use offset and limit to read more]'
  }
  #write(args: Args) {
    const target = this.#resolve(args.path!, true)!
    if (target.old) text(target.path, target.old)
    return replace(target.path, args.content!, target.old)
  }
  #edit(args: Args) {
    const target = this.#resolve(args.path!, false)
    if (!target || !target.old) return 'NOT_FOUND'
    const content = text(target.path, target.old)
    const edited = editText(content, args.old!, args.new!, args.replace_all === 'true')
    if (!edited.ok) return edited.code
    if (Buffer.byteLength(edited.content) > MAX_FILE) return 'WRITE_FAILED'
    replace(target.path, edited.content, target.old)
    return 'edited'
  }
  #patch(args: Args) {
    const parsed = parsePatch(args.patch!)
    if (!parsed.ok) return 'INVALID_PATCH'
    const target = this.#resolve(parsed.patch.path, false)
    if (!target || !target.old) return 'NOT_FOUND'
    const content = text(target.path, target.old)
    const applied = applyPatch(content, parsed.patch)
    if (!applied.ok) return 'PATCH_FAILED'
    if (Buffer.byteLength(applied.content) > MAX_FILE) return 'WRITE_FAILED'
    replace(target.path, applied.content, target.old)
    return 'patched'
  }
  #grep(args: Args) {
    const root = this.#searchRoot(args.path)
    if (!root) return 'NOT_FOUND'
    const pattern = args.pattern!
    const regex = args.regex === 'true' ? new RegExp(pattern) : undefined
    const max = args.maxResults === undefined ? 100 : Number(args.maxResults)
    const context = args.context === undefined ? 0 : Number(args.context)
    const filter = args.glob === undefined ? undefined : globRegExp(args.glob)
    const byPath = args.glob?.includes('/') === true
    const files: string[] = []
    if (root.dir) this.#walk(root.path, root.rel, files)
    else files.push(root.rel)
    const output: string[] = []
    let matched = 0
    let truncated = false
    for (const rel of files) {
      const relative = root.rel ? rel.slice(root.rel.length + 1) : rel
      if (filter) {
        const candidate = byPath ? relative : relative.split('/').pop()!
        if (!filter.test(candidate)) continue
      }
      let content: string
      try {
        content = this.#content(rel)
      } catch {
        continue
      }
      const lines = content.split('\n')
      if (content.endsWith('\n')) lines.pop()
      const matches: number[] = []
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!
        if (regex ? regex.test(line) : line.includes(pattern)) matches.push(index)
      }
      if (!matches.length) continue
      const room = max - matched
      if (matches.length > room) {
        truncated = true
        matches.length = room
      }
      const shown = new Set(matches)
      const shownLines = new Set<number>()
      for (const index of matches)
        for (
          let line = Math.max(0, index - context);
          line <= Math.min(lines.length - 1, index + context);
          line++
        )
          shownLines.add(line)
      for (const index of [...shownLines].sort((a, b) => a - b)) {
        const hit = shown.has(index)
        output.push(
          rel + (hit ? ':' : '-') + (index + 1) + (hit ? ': ' : '- ') + lines[index],
        )
      }
      matched += matches.length
      if (matched >= max) {
        truncated = true
        break
      }
    }
    if (!output.length) return 'NO_MATCH'
    return output.join('\n') + (truncated ? `\n[results truncated at ${max}; refine the search]` : '')
  }
  #glob(args: Args) {
    const root = this.#searchRoot(args.path)
    if (!root) return 'NOT_FOUND'
    if (!root.dir) return 'NOT_A_DIRECTORY'
    const regex = globRegExp(args.pattern!)
    const max = args.maxResults === undefined ? 200 : Number(args.maxResults)
    const files: string[] = []
    this.#walk(root.path, root.rel, files)
    const matched: string[] = []
    let truncated = false
    for (const rel of files) {
      const relative = root.rel ? rel.slice(root.rel.length + 1) : rel
      if (!regex.test(relative)) continue
      if (matched.length === max) {
        truncated = true
        break
      }
      matched.push(rel)
    }
    if (!matched.length) return 'NO_MATCH'
    return matched.join('\n') + (truncated ? `\n[results truncated at ${max}; refine the pattern]` : '')
  }
  #list(args: Args) {
    const root = this.#searchRoot(args.path)
    if (!root) return 'NOT_FOUND'
    if (!root.dir) return 'NOT_A_DIRECTORY'
    const entries: string[] = []
    for (const entry of readdirSync(root.path, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name === 'node_modules' || sensitive.test(entry.name)) continue
      const rel = root.rel ? root.rel + '/' + entry.name : entry.name
      if (entry.isDirectory()) entries.push(rel + '/')
      else if (entry.isFile()) entries.push(rel)
    }
    return entries.length ? entries.join('\n') : 'NO_ENTRIES'
  }
  async capabilities(scope: Scope) {
    if (this.#closed.signal.aborted) throw Error('CLOSED')
    if (bindingKey(scope) !== this.#ops.owner) throw Error('DENIED')
    return [...this.#ops.tools]
  }
  async *execute(req: BodyRequest, signal: AbortSignal): AsyncGenerator<BodyEvent> {
    if (this.#closed.signal.aborted) throw Error('CLOSED')
    signal.throwIfAborted()
    const { executionId } = req
    if (!valid(req.action)) {
      yield unusable(executionId)
      return
    }
    const entry = this.#ops.launch(req)
    const cancel = () => this.#ops.lookup('cancel', executionId)
    signal.addEventListener('abort', cancel, { once: true })
    await entry.done
    signal.removeEventListener('abort', cancel)
    const receipt = entry.receipt
    if (receipt.status === 'completed')
      yield { type: 'completed', executionId, result: receipt.result }
    else yield { type: 'failed', executionId, retryable: false }
  }
  async inspect(key: string) {
    return structuredClone(this.#ops.lookup('inspect', key))
  }
  async cancel(key: string) {
    this.#ops.lookup('cancel', key)
  }
  async close() {
    this.#closed.abort()
    this.#outputs.close()
  }
}
