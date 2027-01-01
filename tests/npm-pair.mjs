import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const project = JSON.parse(readFileSync('package.json'))
const product = 'harness'
const scoped = '@kinyo/' + product
const brand = 'friday-' + product
const bin = product === 'harness' ? 'friday' : brand
const expected = { harness: ['.', './body', './a2a'], being: ['.', './client'], chat: [] }[product]

test('the two npm artifacts are public, version-locked and forward the same API and CLI', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'friday-pair-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const run = (file, ...args) =>
    execFileSync(file, args, {
      cwd,
      encoding: 'utf8',
      timeout: 30000,
      env: { PATH: process.env.PATH, HOME: cwd, npm_config_cache: join(cwd, 'cache') },
    })
  const archives = ['kinyo-' + product, brand].map((file) => resolve('dist/npm', file + '.tgz'))
  const [core, alias] = archives.map((file) =>
    JSON.parse(run('tar', '-xOf', file, 'package/package.json')),
  )
  assert.equal(core.name, scoped)
  assert.equal(alias.name, brand)
  for (const pkg of [core, alias]) {
    assert.equal(pkg.version, project.version)
    assert.equal(pkg.private, undefined)
    assert.equal(pkg.publishConfig.access, 'public')
    assert.equal(
      pkg.repository.url,
      'git+https://github.com/yamiyang/' + (product === 'harness' ? 'friday-harness' : brand) + '.git',
    )
    assert.deepEqual(Object.keys(pkg.bin), [bin])
    assert.deepEqual(Object.keys(pkg.exports).sort(), [...expected, './cli'].sort())
    assert.equal(pkg.scripts, undefined)
  }
  assert.deepEqual(alias.dependencies, { [scoped]: core.version })
  assert.ok(
    run('tar', '-tzf', archives[1])
      .split('\n')
      .every((p) => !p || /^package\/(README.md|package.json|cli.mjs|\w+\.(js|d.ts))$/.test(p)),
  )
  run(
    'npm',
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-bin-links',
    '--no-audit',
    '--no-fund',
    ...archives,
  )
  const root = join(cwd, 'node_modules')
  for (const sub of expected) {
    const suffix = sub.slice(1)
    run(
      process.execPath,
      '--input-type=module',
      '-e',
      `
      import * as primary from '${scoped + suffix}'
      import * as alternate from '${brand + suffix}'
      import assert from 'node:assert/strict'
      assert.ok(Object.keys(primary).length)
      assert.deepEqual(Object.keys(primary),Object.keys(alternate))
      for(const key of Object.keys(primary))assert.equal(primary[key],alternate[key])
    `,
    )
    assert.match(readFileSync(join(root, brand, alias.exports[sub].types), 'utf8'), /@kinyo\//)
  }
  const help = (pkg) => run(process.execPath, join(root, pkg.name, pkg.bin[bin]), '--help')
  const reference = help(core)
  assert.match(reference, /friday/)
  assert.equal(help(alias), reference)
  const nested = join(root, brand, 'node_modules', '@kinyo')
  mkdirSync(nested, { recursive: true })
  renameSync(join(root, scoped), join(nested, product))
  assert.equal(help(alias), reference)
})
