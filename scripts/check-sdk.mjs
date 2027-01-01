import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const archive = resolve(process.argv[2])
const cwd = mkdtempSync(join(tmpdir(), 'friday-consumer-'))
try {
  const env = { HOME: cwd, PATH: process.env.PATH, npm_config_cache: join(cwd, 'cache') }
  const run = (bin, ...args) =>
    execFileSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 30000 })
  const manifest = JSON.parse(run('tar', '-xOf', archive, 'package/package.json'))
  assert.equal(manifest.name, '@kinyo/harness')
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.bin.friday, 'bin/friday.mjs')
  const files = run('tar', '-tzf', archive)
  assert.match(files, /package\/body\/worker\.mjs/)
  assert.doesNotMatch(files, /\/(cli|testkit|node_modules)\//)
  run(
    'npm',
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-package-lock',
    '--no-audit',
    '--no-fund',
    archive,
  )
  copyFileSync('tests/sdk/consumer.mts', join(cwd, 'consumer.mts'))
  execFileSync(
    process.execPath,
    [
      resolve('node_modules/typescript/bin/tsc'),
      '--module',
      'nodenext',
      '--target',
      'es2023',
      '--strict',
      '--types',
      'node',
      '--typeRoots',
      resolve('node_modules/@types'),
      'consumer.mts',
    ],
    { cwd, env, stdio: 'inherit', timeout: 30000 },
  )
  run(process.execPath, 'consumer.mjs')
  console.log(
    'Verified standalone SDK types, memory plugin, review, model injection and legacy configuration offline.',
  )
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
