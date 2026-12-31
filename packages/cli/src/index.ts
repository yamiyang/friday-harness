import process from 'node:process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import {
  LocalBody,
  connectDocker,
  connectSSH,
  readLocalPolicy,
  saveLocalPolicy,
} from '@friday/body'
import { runCLI } from './commands.js'
export { runCLI, type ConsoleIO } from './commands.js'

export async function main() {
  const dir = join(homedir(), '.friday')
  function read(path: string) {
    try {
      return readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }
  const bodies = join(dir, 'bodies.json')
  const file = join(dir, 'config.json')
  const { stdin, stdout, stderr } = process
  process.exitCode = await runCLI(process.argv.slice(2), {
    env: process.env,
    now: performance.now.bind(performance),
    interactive: Boolean(stdin.isTTY && stdout.isTTY && stderr.isTTY),
    async openBody({ scope, type, target, image, exec }) {
      const options = { scope, image, exec }
      const local =
        type === 'local' ? new LocalBody({ scope, exec, root: process.cwd() }) : undefined
      const handle = local
        ? { body: local, close: () => local.close() }
        : type === 'ssh'
          ? await connectSSH({
              ...options,
              target: target!,
              agentSocket: process.env.SSH_AUTH_SOCK,
            })
          : await connectDocker(options)
      let closing: Promise<void> | undefined
      function close() {
        process.off('SIGINT', interrupt)
        process.off('SIGTERM', terminate)
        return (closing ??= handle.close())
      }
      function interrupt() {
        void close().finally(() => process.exit(130))
      }
      function terminate() {
        void close().finally(() => process.exit(143))
      }
      process.once('SIGINT', interrupt)
      process.once('SIGTERM', terminate)
      return { body: handle.body, close }
    },
    waitForStop() {
      return new Promise<void>((resolve) => {
        function stop() {
          clearTimeout(timer)
          process.off('SIGTERM', stop)
          process.off('SIGINT', stop)
          resolve()
        }
        const timer = setTimeout(stop, 3550000)
        process.once('SIGTERM', stop)
        process.once('SIGINT', stop)
      })
    },
    readConfig: () => read(file),
    readPolicy: (being, body) => readLocalPolicy(homedir(), being, body),
    savePolicy: (policy, being, body) => saveLocalPolicy(homedir(), policy, being, body),
    readBodies: () => read(bodies),
    saveBodies(value) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const temp = bodies + '.' + crypto.randomUUID()
      try {
        writeFileSync(temp, value, { mode: 0o600, flag: 'wx' })
        renameSync(temp, bodies)
      } catch (error) {
        rmSync(temp, { force: true })
        throw error
      }
    },
    saveConfig(value) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(file, value, { mode: 0o600, flag: 'wx' })
    },
    write: (text) => stdout.write(text),
    error: (text) => stderr.write(text),
    ask(prompt, signal) {
      return new Promise((resolve) => {
        const reader = createInterface({ input: stdin, output: stderr, historySize: 0 })
        const stop = () => reader.close()
        signal?.addEventListener('abort', stop, { once: true })
        reader.once('close', () => {
          signal?.removeEventListener('abort', stop)
          resolve(undefined)
        })
        reader.question(prompt, (answer) => {
          resolve(answer)
          reader.close()
        })
      })
    },
  })
}
