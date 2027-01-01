// Stage only the compiled runtime closure. Preserve the worker URL relative to body/ssh.js.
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
const output = resolve('dist/sdk')
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, 'stage-'))
try {
  const { engines } = JSON.parse(readFileSync('package.json', 'utf8'))
  const { version } = JSON.parse(readFileSync('packages/agent/package.json', 'utf8'))
  const entry = (name) => ({
    types: './' + name + '/index.d.ts',
    default: './' + name + '/index.js',
  })
  const manifest = {
    name: 'fridai-sdk',
    version,
    type: 'module',
    engines,
    description: 'Friday Harness SDK with composable model, context and tool providers for Node.js',
    exports: { '.': entry('agent'), './body': entry('body'), './a2a': entry('a2a') },
    repository: { type: 'git', url: 'git+https://github.com/yamiyang/friday.git' },
    license: 'UNLICENSED',
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  copyFileSync('docs/sdk.md', join(stage, 'README.md'))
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
  const packed = execFileSync(
    'npm',
    ['pack', '--offline', '--json', '--ignore-scripts', '--pack-destination', output],
    { cwd: stage, encoding: 'utf8' },
  )
  const archive = join(output, JSON.parse(packed)[0].filename)
  execFileSync(process.execPath, ['scripts/check-sdk.mjs', archive], { stdio: 'inherit' })
  console.log(archive)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
