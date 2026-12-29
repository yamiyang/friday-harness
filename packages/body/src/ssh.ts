import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { frames } from './stdio.js'
import type { Binding } from './worker.js'

// Only a local bundle's byte count and digest enter the fixed bootstrap.
// The SSH destination is its own argument. Requests never become shell text.
function bootstrap(bytes: Buffer) {
  const hash = createHash('sha256').update(bytes).digest('hex')
  return [
    'set -eu',
    'umask 077',
    'd=$(mktemp -d /tmp/friday.XXXXXXXXXX)',
    'trap \'rm -f "$d/worker.mjs"; rmdir "$d"\' EXIT',
    'head -c ' + bytes.length + ' > "$d/worker.mjs"',
    'echo "' + hash + '  $d/worker.mjs" | sha256sum -c - >/dev/null',
    'node "$d/worker.mjs"',
  ].join('\n')
}

export function pipe(
  target: string,
  scope: Binding,
  exec: boolean,
  image?: string,
  agentSocket?: string,
) {
  const bundle = readFileSync(new URL('./worker.mjs', import.meta.url))
  const child = spawn(
    'ssh',
    [
      '-T',
      '-oBatchMode=yes',
      '-oStrictHostKeyChecking=yes',
      '-oForwardAgent=no',
      '-oClearAllForwardings=yes',
      '-oControlPath=none',
      '-oConnectTimeout=10',
      '-oServerAliveInterval=10',
      '-oServerAliveCountMax=2',
      '--',
      target,
      bootstrap(bundle),
    ],
    {
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', SSH_AUTH_SOCK: agentSocket },
    },
  )
  let dead = false
  const exited = new Promise<void>((resolve) =>
    child.on('close', () => {
      dead = true
      resolve()
    }),
  )
  function stop() {
    dead = true
    child.kill('SIGKILL')
  }
  child.on('error', stop)
  child.stdin.on('error', stop)
  const reader = frames(child.stdout)
  child.stdin.write(bundle)
  child.stdin.write(JSON.stringify({ version: 1, scope, image, exec }) + '\n')
  let seq = 0
  let ready = Promise.resolve()
  async function exchange(request: unknown) {
    if (dead) throw Error('SSH_UNAVAILABLE')
    const current = ++seq
    let timer: ReturnType<typeof setTimeout>
    try {
      child.stdin.write(JSON.stringify({ seq: current, request }) + '\n')
      const next = await Promise.race([
        reader.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error()), current === 1 ? 75000 : 5000)
        }),
      ])
      if (next.done || next.value.seq !== current || next.value.error) throw Error()
      return next.value.value
    } catch {
      stop()
      throw Error('SSH_UNAVAILABLE')
    } finally {
      clearTimeout(timer!)
    }
  }
  return {
    rpc(method: string, id?: string, data?: unknown) {
      const reply = ready.then(() => exchange({ method, id, data, version: 1, scope }))
      ready = reply.then(
        () => {},
        () => {},
      )
      return reply
    },
    async close() {
      child.stdin.end()
      let timer: ReturnType<typeof setTimeout>
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            stop()
            resolve()
          }, 5000)
        }),
      ])
      clearTimeout(timer!)
    },
  }
}
