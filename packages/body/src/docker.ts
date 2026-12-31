import { inspection } from './inspection.js'
import { explain, type launch } from './shell.js'
import type { Action, BodyEvent } from '@friday/protocol'
export interface Sandbox {
  run(action: Action, signal: AbortSignal): Promise<string>
  close(): Promise<void>
}
type Driver = (args: string[]) => Promise<string>
type Runner = (args: string[], signal: AbortSignal) => ReturnType<typeof launch>

// Values travel as positional parameters, never as shell source for file operations.
const guard = `
p="./$1"
part=$p
while [ "$part" != "." ]; do
  if [ -L "$part" ]; then printf 'INVALID_PATH'; exit 0; fi
  part=$(dirname "$part")
done
`
const read = guard + 'if [ -f "$p" ]; then cat "$p"; else printf NOT_FOUND; fi'
const write =
  guard +
  'if mkdir -p "$(dirname "$p")" && printf %s "$2" > "$p"; then printf written; else printf WRITE_FAILED; fi'
const shell = '/bin/sh -c "$@" 2>&1; printf "\\nexit=%s" "$?"'

export function command({ name, args }: Action): string[] {
  const fields =
    name === 'fs.write'
      ? ['path', 'content']
      : name === 'fs.read'
        ? ['path']
        : name === 'sandbox.exec'
          ? ['command']
          : []
  if (
    !fields.length ||
    Object.keys(args).length !== fields.length ||
    fields.some(
      (k) =>
        typeof args[k] !== 'string' || args[k].includes('\0') || Buffer.byteLength(args[k]) > 24576,
    )
  )
    throw Error('INVALID_ACTION')
  if (name === 'sandbox.exec')
    return [shell, 'friday', ...(inspection(args.command!) ?? [args.command!])]
  const path = args.path!
  if (
    path.length > 1024 ||
    /[\\\x00-\x1f]/.test(path) ||
    path.split('/').some((x) => !x || x === '.' || x === '..')
  )
    throw Error('INVALID_ACTION')
  return name === 'fs.read' ? [read, 'friday', path] : [write, 'friday', path, args.content!]
}

export function valid(action: Action) {
  try {
    command(action)
    return true
  } catch {
    return false
  }
}
/** Nothing ran, so the model can simply correct the call. */
export const unusable = (executionId: string): BodyEvent => ({
  type: 'failed',
  executionId,
  retryable: false,
  outcome: 'not_applied',
  code: 'INVALID_ARGUMENTS',
})

export async function startDocker(image: string, driver: Driver, runner: Runner): Promise<Sandbox> {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('INVALID_IMAGE')
  const id = (
    await driver([
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--user=65534:65534',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--pids-limit=64',
      '--memory=256m',
      '--memory-swap=256m',
      '--cpus=1',
      '--log-driver=none',
      '--tmpfs=/workspace:rw,nosuid,nodev,noexec,size=64m,uid=65534,gid=65534,mode=0700',
      '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777',
      '--workdir=/workspace',
      '--entrypoint=/bin/sleep',
      image,
      '3600',
    ])
  ).trim()
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('DOCKER_START')
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await driver(['rm', '-f', id])
  }
  return {
    close,
    async run(action, signal) {
      if (closed) throw Error('SANDBOX_CLOSED')
      const argv = command(action)
      // Killing the local CLI alone does not stop what runs in the container. Signal
      // everything there except its init, so the files survive for the next call.
      async function reap() {
        try {
          await driver(['exec', id, '/bin/sh', '-c', 'kill -9 -1'])
        } catch {
          // The container no longer answers. Never leave a command running in it.
          await close().catch(() => {})
        }
      }
      let result: Awaited<ReturnType<Runner>>
      try {
        result = await runner(['exec', id, '/bin/sh', '-c', ...argv], signal)
        if (!result.stopped && result.code !== 0) throw Error()
      } catch {
        await reap()
        throw Error('SANDBOX_FAILED')
      }
      if (!result.stopped) return result.output
      await reap()
      return result.output + explain(result.stopped) + '\nexit=' + result.code
    },
  }
}
