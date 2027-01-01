// Build the installable CLI from an explicit allowlist. Workspace manifests stay private.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { rolldown } from 'rolldown'

const { bin, version } = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
const { engines } = JSON.parse(readFileSync('package.json', 'utf8'))
const output = resolve('dist')
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, 'fridai-'))
try {
  const manifest = {
    name: 'fridai',
    version,
    description:
      'Friday Harness coding agent CLI for OpenAI-compatible models with local projects, Docker and SSH workspaces',
    type: 'module',
    engines,
    bin,
    files: [bin.fridai, 'bin/worker.mjs'],
    repository: { type: 'git', url: 'git+https://github.com/yamiyang/friday.git' },
    license: 'UNLICENSED',
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  copyFileSync('packages/cli/README.md', join(stage, 'README.md'))
  const bundle = await rolldown({
    input: join('packages/cli', bin.fridai),
    platform: 'node',
    onLog(level, log, forward) {
      if (log.code === 'UNRESOLVED_IMPORT') throw Error(log.message)
      forward(level, log)
    },
  })
  const file = join(stage, bin.fridai)
  try {
    await bundle.write({ file, format: 'esm' })
  } finally {
    await bundle.close()
  }
  copyFileSync('packages/body/dist/worker.mjs', join(stage, 'bin/worker.mjs'))
  chmodSync(file, 0o755)
  const packed = execFileSync(
    'npm',
    ['pack', '--offline', '--json', '--ignore-scripts', '--pack-destination', output],
    { cwd: stage, encoding: 'utf8' },
  )
  const archive = join(output, JSON.parse(packed)[0].filename)
  execFileSync(process.execPath, ['scripts/check-package.mjs', archive], { stdio: 'inherit' })
  console.log(archive)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
