// Stage only the compiled runtime closure. Preserve the worker URL relative to body/ssh.js.
import { addCLI } from './pack-cli.mjs'
import { packPair } from './pack-pair.mjs'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

const modules = [
  'a2a',
  'agent',
  'body',
  'harness',
  'kernel',
  'memory',
  'protocol',
  'provider-compatible',
  'runtime',
]
const output = resolve('dist')
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, 'stage-'))
try {
  const { engines, name, version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const cli = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
  if (
    cli.version !== version ||
    JSON.parse(readFileSync('packages/agent/package.json', 'utf8')).version !== version
  )
    throw Error('Align CLI, SDK and release versions')
  const entry = (name) => ({
    types: './' + name + '/index.d.ts',
    default: './' + name + '/index.js',
  })
  const manifest = {
    name,
    bin: cli.bin,
    version,
    type: 'module',
    engines,
    description: 'Friday Harness SDK with composable model, context and tool providers for Node.js',
    exports: { '.': entry('agent'), './body': entry('body'), './a2a': entry('a2a') },
    repository: { type: 'git', url: 'git+https://github.com/yamiyang/friday-harness.git' },
    license: 'UNLICENSED',
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  copyFileSync('README.md', join(stage, 'README.md'))
  for (const name of modules) {
    const root = join('packages', name)
    mkdirSync(join(stage, name))
    // Derive the allowlist from source files so stale compiler output cannot ship.
    for (const file of readdirSync(join(root, 'src')).filter((f) => f.endsWith('.ts'))) {
      for (const suffix of ['.js', '.d.ts']) {
        const artifact = file.slice(0, -3) + suffix
        const compiled = readFileSync(join(root, 'dist', artifact), 'utf8')
        const source = compiled.replace(/(['"])@friday\/([a-z0-9-]+)\1/g, (_, quote, dep) => {
          if (!modules.includes(dep)) throw Error('Unexpected SDK dependency ' + dep)
          return quote + '../' + dep + '/index.js' + quote
        })
        writeFileSync(join(stage, name, artifact), source)
      }
    }
  }
  copyFileSync('packages/body/dist/worker.mjs', join(stage, 'body/worker.mjs'))
  await addCLI(stage, cli.bin)
  const archive = join(output, 'kinyo-harness-' + version + '.tgz')
  packPair(stage, manifest, archive)
  execFileSync(process.execPath, ['scripts/check-package.mjs', archive], { stdio: 'inherit' })
  execFileSync(process.execPath, ['scripts/check-sdk.mjs', archive], { stdio: 'inherit' })
  console.log(archive)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
