import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const file = resolve(process.argv[2])
const home = mkdtempSync(join(tmpdir(), 'friday-verify-'))
const prefix = join(home, 'install')
function run(command, args, status = 0) {
  const result = spawnSync(command, args, {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH, npm_config_cache: join(home, 'cache') },
    encoding: 'utf8',
    timeout: 20000,
  })
  assert.equal(result.status, status, result.error?.message ?? result.stderr)
  return result.stdout
}
try {
  const manifest = JSON.parse(run('tar', ['-xOf', file, 'package/package.json']))
  assert.equal(manifest.name, '@kinyo/harness')
  assert.deepEqual(Object.keys(manifest.bin), ['friday'])
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.private, undefined)
  assert.deepEqual(
    run('tar', ['-tzf', file])
      .trim()
      .split('\n')
      .filter(
        (path) =>
          !/^package\/(a2a|agent|body|harness|kernel|memory|protocol|provider-compatible|runtime)\/([a-z-]+\.(js|d\.ts)|worker\.mjs)$/.test(
            path,
          ),
      )
      .sort(),
    [
      'package/README.md',
      'package/bin/friday.mjs',
      'package/bin/worker.mjs',
      'package/package.json',
    ],
  )
  run('npm', [
    'install',
    '--global',
    '--prefix',
    prefix,
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    file,
  ])
  const primary = join(prefix, 'bin', 'friday')
  const help = run(primary, ['--help'])
  assert.match(help, /friday chat/)
  assert.equal(run(primary, ['--version']).trim(), manifest.version)
  assert.equal(JSON.parse(run(primary, ['body', 'show', '--json'])).type, 'local')
  assert.doesNotMatch(run(primary, ['body', 'list']), /mock/i)
  assert.doesNotMatch(
    run('tar', ['-xOf', file, 'package/bin/friday.mjs']),
    /mock@1|class MockBody|mockTools|test\.run/,
  )
  const note = join(home, 'note.txt')
  writeFileSync(note, 'project file')
  const task = (prompt, status, ...flags) =>
    JSON.parse(
      run(
        process.execPath,
        [
          '--import',
          resolve('tests/installed-model.mjs'),
          primary,
          'run',
          prompt,
          '--json',
          ...flags,
        ],
        status,
      ),
    )
  assert.equal(task('read', 0).output, 'project file')
  assert.equal(task('write', 0).output, 'written')
  assert.equal(task('clear', 1).output, 'denied')
  assert.equal(readFileSync(note, 'utf8'), 'changed')
  run('git', ['init', '-q'])
  assert.match(task('pwd', 0).output, /friday-verify-.*exit=0/s)
  assert.match(task('list', 0).output, /note[.]txt/)
  assert.match(task('status', 0).output, /[?][?] note[.]txt/)
  assert.equal(task('compound', 1).output, 'denied')
  assert.equal(task('shell', 1).output, 'denied')
  assert.equal(task('shell', 0, '--trust').output, 'changed\nexit=0')
  assert.equal(task('private', 0, '--trust').output, 'ACCESS_DENIED')
  assert.equal(task('clear', 0, '--trust').output, 'written')
  assert.equal(readFileSync(note, 'utf8'), '')
  run(primary, ['body', 'add', 'dev', '--ssh', 'user@build'])
  run(primary, ['body', 'use', 'dev'])
  assert.equal(JSON.parse(run(primary, ['body', 'show', '--json'])).target, 'user@build')
  run(primary, ['body', 'use', 'mock'], 2)
  run(primary, ['body', 'use', 'local'])
  run(primary, ['body', 'remove', 'dev'])
  assert.equal(run(primary, ['--help']), help)
  run(primary, ['init'])
  const config = join(home, '.friday', 'config.json')
  const original = readFileSync(config, 'utf8')
  assert.equal(JSON.parse(original).body.type, 'local')
  run(primary, ['init'], 2)
  assert.equal(readFileSync(config, 'utf8'), original)
  const diagnostic = run(primary, ['doctor', '--json'], 2)
  assert.equal(JSON.parse(diagnostic).output, 'INVALID_CONFIG')
  assert.equal(run(primary, ['doctor', '--json'], 2), diagnostic)
  console.log('Verified offline npm installation, the CLI and shared configuration.')
} finally {
  rmSync(home, { recursive: true, force: true })
}
