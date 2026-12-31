import { unusable, valid } from './docker.js'
import { outputs } from './output.js'
import { runCommand } from './shell.js'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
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

const limit = 24576
const sensitive = /^(?:\.|id_(?:rsa|ed25519|ecdsa|dsa)$|.*\.(?:pem|key|p12|pfx)$)/i
const metadata = (path: string) => lstatSync(path, { throwIfNoEntry: false })
function same(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino
}

// Reject special files before opening them. Read at most one bounded text file.
function text(path: string, expected: Stats) {
  if (!expected.isFile() || expected.nlink !== 1 || expected.size > limit) throw Error()
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!same(expected, fstatSync(fd))) throw Error()
    const data = Buffer.alloc(limit + 1)
    const count = readSync(fd, data)
    if (count !== expected.size || data.subarray(0, count).includes(0)) throw Error()
    return new TextDecoder('utf8', { fatal: true }).decode(data.subarray(0, count))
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

export type LocalOptions = { scope: Binding; root?: string; exec?: boolean }
export class LocalBody implements Body {
  readonly id = 'local@1:' + crypto.randomUUID()
  readonly #root: string
  readonly #initial: Stats
  readonly #ops: ReturnType<typeof operations>
  readonly #closed = new AbortController()
  readonly #outputs = outputs()
  constructor({ scope, root = '.', exec = false }: LocalOptions) {
    this.#root = realpathSync(root)
    this.#initial = lstatSync(this.#root)
    if (this.#root === dirname(this.#root) || !this.#initial.isDirectory())
      throw Error('INVALID_ROOT')
    this.#ops = operations(
      this.id,
      scope,
      {
        run: async (action, signal) => {
          if (!same(this.#initial, lstatSync(this.#root))) return 'ACCESS_DENIED'
          if (action.name === 'sandbox.exec')
            return runCommand(
              this.#root,
              action.args.command!,
              AbortSignal.any([signal, this.#closed.signal]),
              this.#outputs,
            )
          return this.#file(action)
        },
      },
      exec === true,
    )
  }
  #file({ name, args }: Action) {
    try {
      const parts = args.path!.split('/')
      if (parts.some((part) => sensitive.test(part))) throw Error()
      const leaf = parts.pop()!
      let dir = this.#root
      for (const part of parts) {
        dir = join(dir, part)
        const parent = metadata(dir)
        if (!parent) {
          if (name === 'fs.read') return 'NOT_FOUND'
          mkdirSync(dir, { mode: 0o700 })
        } else if (!parent.isDirectory()) throw Error()
      }
      const path = join(dir, leaf)
      const old = metadata(path)
      const value = old ? text(path, old) : 'NOT_FOUND'
      if (name === 'fs.read') return value
      return replace(path, args.content!, old)
    } catch {
      return 'ACCESS_DENIED'
    }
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
