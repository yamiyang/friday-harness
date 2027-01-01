import { chmodSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { rolldown } from 'rolldown'

export async function addCLI(stage, bin) {
  const bundle = await rolldown({
    input: join('packages/cli', bin.friday),
    platform: 'node',
    onLog(level, log, forward) {
      if (log.code === 'UNRESOLVED_IMPORT') throw Error(log.message)
      forward(level, log)
    },
  })
  const file = join(stage, bin.friday)
  try {
    await bundle.write({ file, format: 'esm' })
  } finally {
    await bundle.close()
  }
  copyFileSync('packages/body/dist/worker.mjs', join(stage, 'bin/worker.mjs'))
  chmodSync(file, 0o755)
}
