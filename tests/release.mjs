import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { packPair } from '../scripts/pack-pair.mjs'
import { release } from '../scripts/release.mjs'

const name = '@kinyo/harness',
  version = '2.0.0-alpha.10'
const project = { name, version }
function fixture(t) {
  const original = process.cwd()
  const root = mkdtempSync(join(tmpdir(), 'friday-registry-'))
  t.after(() => {
    process.chdir(original)
    rmSync(root, { recursive: true, force: true })
  })
  process.chdir(root)
  mkdirSync('stage')
  writeFileSync('stage/README.md', 'test')
  writeFileSync('stage/main.js', 'export const example = 1')
  const pack = (pkg = project) =>
    packPair(
      'stage',
      { ...pkg, bin: { friday: 'main.js' }, exports: { '.': './main.js', './body': './main.js' } },
      'standalone.tgz',
    )
  pack()
  const published = [],
    seen = []
  const request = async (url) => {
    seen.push(url)
    return new Response(null, { status: 404 })
  }
  const run = (
    fetch = request,
    pkg = project,
    tag = 'v' + pkg.version,
    publish = (args) => published.push(args),
  ) => release(pkg, tag, fetch, publish)
  const existing = (file, channel = version) =>
    new Response(
      JSON.stringify({
        'dist-tags': { next: channel },
        versions: {
          [version]: {
            dist: {
              integrity:
                'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64'),
            },
          },
        },
      }),
    )
  return { pack, run, published, seen, existing }
}
test('preflight both names before publishing the implementation and forwarding entry', async (t) => {
  const { run, published, seen, pack } = fixture(t)
  await run()
  assert.deepEqual(seen, [
    'https://registry.npmjs.org/@kinyo%2Fharness',
    'https://registry.npmjs.org/friday-harness',
  ])
  assert.deepEqual(
    published,
    ['kinyo', 'friday'].map((prefix) => [
      'publish',
      './dist/npm/' + prefix + '-harness.tgz',
      '--access',
      'public',
      '--tag',
      'next',
      '--ignore-scripts',
    ]),
  )
  const stable = { name, version: '2.0.0' }
  pack(stable)
  await run(
    async () => new Response(JSON.stringify({ 'dist-tags': { latest: '1.9.0' }, versions: {} })),
    stable,
  )
  assert.equal(published.length, 4)
  assert.equal(published.at(-1)[5], 'latest')
})
test('an interrupted release can safely finish only its missing half', async (t) => {
  const { run, published, existing } = fixture(t)
  await run(async (url) =>
    url.includes('@') ? existing('standalone.tgz') : new Response(null, { status: 404 }),
  )
  assert.equal(published.length, 1)
  assert.match(published[0][1], /friday-harness/)
  await run(async (url) =>
    existing(url.includes('@') ? 'standalone.tgz' : 'dist/npm/friday-harness.tgz'),
  )
  assert.equal(published.length, 1)
})
test('tag, package identity, archive and registry failures never authorize publishing', async (t) => {
  const { run, published, existing } = fixture(t)
  await assert.rejects(run(undefined, project, 'v2.0.0'), /tag/)
  await assert.rejects(run(undefined, { name, version: '2.0.0-test' }), /version/)
  await assert.rejects(run(undefined, { name: 'wrong', version }), /package/)
  await assert.rejects(run(undefined, { name, version: '1.0.0' }), /archive/)
  await assert.rejects(
    run(async () => new Response(null, { status: 403 })),
    /403/,
  )
  await assert.rejects(
    run(async (url) =>
      url.includes('@') ? new Response(null, { status: 404 }) : existing('standalone.tgz'),
    ),
    /integrity/,
  )
  await assert.rejects(
    run(async () => existing('standalone.tgz', '2.0.0-alpha.11')),
    /newer/,
  )
  await assert.rejects(
    run(async () => existing('standalone.tgz', '2.0.0-rc.0')),
    /newer/,
  )
  await assert.rejects(
    run(async () => existing('standalone.tgz', '2.0.0')),
    /newer/,
  )
  assert.equal(published.length, 0)
})
test('a failed publication cannot advance the forwarding entry', async (t) => {
  const { run } = fixture(t)
  let attempts = 0
  await assert.rejects(
    run(undefined, project, undefined, async () => {
      attempts++
      throw Error('offline')
    }),
    /offline/,
  )
  assert.equal(attempts, 1)
})
test('the workflow publishes only the verified pair from tagged main history', () => {
  const source = readFileSync('.github/workflows/publish.yml', 'utf8')
  for (const fragment of [
    'tags:',
    'workflow',
    'needs: verify',
    'id-token: write',
    'git merge-base --is-ancestor HEAD origin/main',
    'actions/download-artifact',
    'name: npm-pair',
    'scripts/release.mjs',
    'NPM_BOOTSTRAP_TOKEN',
  ])
    assert.ok(source.includes(fragment), fragment)
  assert.doesNotMatch(source, /pull_request_target|pnpm build/)
})
