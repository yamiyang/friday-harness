import { inspection } from './inspection.js'
import { spawn } from 'node:child_process'
import { kill } from 'node:process'

// This tool deliberately runs as the host user. The parent environment is private.
export function runCommand(cwd: string, command: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', ...(inspection(command) ?? [command])], {
      cwd,
      env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    let bytes = 0
    const timer = setTimeout(stop, 30000)
    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      child.stdout.off('data', collect)
      child.stderr.off('data', collect)
    }
    function stop() {
      cleanup()
      if (child.pid) {
        try {
          kill(-child.pid, 'SIGKILL')
        } catch {
          /* The group may have exited before cancellation. */
        }
      }
      reject(Error('LOCAL_COMMAND_FAILED'))
    }
    function collect(chunk: Buffer) {
      bytes += chunk.length
      if (bytes > 24576) stop()
      else chunks.push(chunk)
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.once('error', stop)
    child.once('close', (code) => {
      cleanup()
      if (code === null) reject(Error('LOCAL_COMMAND_FAILED'))
      else resolve(Buffer.concat(chunks).toString() + '\nexit=' + code)
    })
  })
}
