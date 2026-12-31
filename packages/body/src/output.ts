import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HEAD = 16384
const TAIL = 8192
/** Stops only a command that would otherwise fill the disk. */
export const OUTPUT_LIMIT = 1024 ** 3

// One private directory per workspace. The oldest outputs go once all of them pass the limit.
export function outputs() {
  let dir: string | undefined
  let count = 0
  const kept: { path: string; size: number }[] = []
  return {
    create() {
      dir ??= mkdtempSync(join(tmpdir(), 'friday-output-'))
      const path = join(dir, ++count + '.txt')
      return { path, fd: openSync(path, 'wx', 0o600) }
    },
    keep(path: string, size: number) {
      kept.push({ path, size })
      let total = kept.reduce((sum, file) => sum + file.size, 0)
      while (kept.length > 1 && total > OUTPUT_LIMIT) {
        const old = kept.shift()!
        total -= old.size
        rmSync(old.path, { force: true })
      }
    },
    close() {
      if (dir) rmSync(dir, { recursive: true, force: true })
    },
  }
}
export type Outputs = ReturnType<typeof outputs>

/** Collect output of any size. The model gets the start and end, a file gets all of it. */
export function capture(files?: Pick<Outputs, 'create' | 'keep'>) {
  let parts: Buffer[] = []
  let head: Buffer | undefined
  let tail: Buffer = Buffer.alloc(0)
  let size = 0
  let file: { path: string; fd: number } | undefined
  function save(chunk: Buffer) {
    if (!file) return
    try {
      for (let at = 0; at < chunk.length; ) at += writeSync(file.fd, chunk, at)
    } catch {
      // A full disk must not fail the command. Its start and end are still returned.
      const { fd, path } = file
      file = undefined
      closeSync(fd)
      rmSync(path, { force: true })
    }
  }
  function begin() {
    const all = Buffer.concat(parts)
    parts = []
    head = all.subarray(0, HEAD)
    tail = all.subarray(HEAD)
    try {
      file = files?.create()
    } catch {
      // No writable temporary directory. Continue without a file.
    }
    save(all)
  }
  return {
    /** Total bytes so far. */
    add(chunk: Buffer) {
      size += chunk.length
      if (head) {
        tail = Buffer.concat([tail, chunk])
        save(chunk)
      } else {
        parts.push(chunk)
        if (size > HEAD + TAIL) begin()
      }
      if (tail.length > TAIL) tail = tail.subarray(-TAIL)
      return size
    },
    finish() {
      if (!head) return Buffer.concat(parts).toString()
      let hint = 'Ask for a smaller part to see the rest.'
      if (file) {
        closeSync(file.fd)
        files!.keep(file.path, size)
        hint = 'Full output: ' + file.path + ' Read parts of it with tail, sed -n or grep.'
      }
      const omitted = size - head.length - tail.length
      return (
        // A cut can fall inside a character.
        head.toString().replace(/\uFFFD+$/, '') +
        `\n[${omitted} bytes omitted. ${hint}]\n` +
        tail.toString().replace(/^\uFFFD+/, '')
      )
    },
  }
}
