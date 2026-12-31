import { inspection } from './inspection.js'
import { capture, OUTPUT_LIMIT, type Outputs } from './output.js'
import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import { kill } from 'node:process'

/** Longest run of one command. */
export const COMMAND_MS = 600000
// A background child can hold the pipes long after the shell has exited.
const LINGER_MS = 2000

type Result = {
  output: string
  code: number
  /** Why the command was stopped. It may have done part of its work. */
  stopped?: string
}

/** Run a program in its own group. Rejects only if it was cancelled or never started. */
export function launch(
  program: string,
  args: string[],
  { cwd, signal, files }: { cwd?: string; signal?: AbortSignal; files?: Outputs },
) {
  return new Promise<Result>((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const collected = capture(files)
    const timer = setTimeout(() => stop('ran longer than 10 minutes'), COMMAND_MS)
    let linger: ReturnType<typeof setTimeout> | undefined
    let exit: number | undefined
    function release() {
      clearTimeout(timer)
      clearTimeout(linger)
      signal?.removeEventListener('abort', cancel)
      child.stdout.off('data', collect)
      child.stderr.off('data', collect)
      child.off('exit', exited)
      child.off('close', closed)
      return collected.finish()
    }
    function terminate() {
      if (!child.pid) return
      try {
        kill(-child.pid, 'SIGKILL')
      } catch {
        /* The group may have exited before cancellation. */
      }
    }
    function cancel() {
      release()
      terminate()
      reject(Error('COMMAND_FAILED'))
    }
    function stop(reason: string) {
      const output = release()
      terminate()
      resolve({ output, code: 124, stopped: reason })
    }
    function collect(chunk: Buffer) {
      if (collected.add(chunk) > OUTPUT_LIMIT) stop('wrote more than 1 GB of output')
      else if (linger) wait()
    }
    const status = (code: number | null, name: NodeJS.Signals | null) =>
      code ?? 128 + constants.signals[name!]
    function wait() {
      clearTimeout(linger)
      linger = setTimeout(() => {
        const output = release()
        child.stdout.destroy()
        child.stderr.destroy()
        const note = '\n[A background job is still running. Its later output is not captured.]'
        resolve({ output: output + note, code: exit! })
      }, LINGER_MS)
    }
    function exited(code: number | null, name: NodeJS.Signals | null) {
      exit = status(code, name)
      wait()
    }
    function closed(code: number | null, name: NodeJS.Signals | null) {
      resolve({ output: release(), code: status(code, name) })
    }
    signal?.addEventListener('abort', cancel, { once: true })
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.once('error', cancel)
    child.once('exit', exited)
    child.once('close', closed)
  })
}

export const explain = (reason: string) =>
  `\n[Stopped: the command ${reason}. Changes it already made remain. Continue in smaller steps, or run it in the background with its output in a file.]`

// This tool deliberately runs as the host user. The parent environment is private.
export async function runCommand(
  cwd: string,
  command: string,
  signal: AbortSignal,
  files?: Outputs,
) {
  const { output, code, stopped } = await launch(
    '/bin/sh',
    ['-c', ...(inspection(command) ?? [command])],
    { cwd, signal, files },
  )
  return output + (stopped ? explain(stopped) : '') + '\nexit=' + code
}
