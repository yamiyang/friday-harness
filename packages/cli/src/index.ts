import process from 'node:process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { runCLI } from './commands.js'
export { runCLI, type ConsoleIO } from './commands.js'

export async function main() {
  const dir = join(homedir(), '.friday')
  const file = join(dir, 'config.json')
  const { stdin, stdout, stderr } = process
  process.exitCode = await runCLI(process.argv.slice(2), {
    env: process.env,
    now: performance.now.bind(performance),
    interactive: Boolean(stdin.isTTY && stdout.isTTY && stderr.isTTY),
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
    readConfig() {
      try {
        return readFileSync(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },
    saveConfig(value) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(file, value, { mode: 0o600, flag: 'wx' })
    },
    write: (text) => stdout.write(text),
    error: (text) => stderr.write(text),
    ask(prompt) {
      return new Promise((resolve) => {
        const reader = createInterface({ input: stdin, output: stderr, historySize: 0 })
        reader.once('close', () => resolve(undefined))
        reader.question(prompt, (answer) => {
          resolve(answer)
          reader.close()
        })
      })
    },
  })
}
