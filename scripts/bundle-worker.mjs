import { rolldown } from 'rolldown'
const bundle = await rolldown({ input: 'packages/body/bin/worker.mjs', platform: 'node' })
try {
  await bundle.write({ file: 'packages/body/dist/worker.mjs', format: 'esm' })
} finally {
  await bundle.close()
}
