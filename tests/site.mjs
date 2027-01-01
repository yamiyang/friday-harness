import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
const read = (file) => readFileSync(file, 'utf8')
const page = read('website/index.html')
test('every visible section has a Muser canvas host, with no HTML layout or DOM controls', () => {
  for (const id of ['nav', 'home', 'features', 'demo', 'quickstart', 'footer'])
    assert.ok(page.replace(/\s+/g, ' ').includes('<canvas id="' + id + '"'), id)
  assert.doesNotMatch(page, /<(?:article|button|img|section|nav|header|footer|a|div)\b/)
  assert.match(read('scripts/site/app.js'), /new Muser\(/)
  assert.match(read('scripts/site/paint.js'), /useElement\(/)
  assert.match(read('scripts/site/paint.js'), /muser-text/)
  assert.match(read('scripts/site/machine.js'), /extends ThreeStage/)
})
test('site assets work under a subpath without external scripts, fonts or images', () => {
  for (const [, ref] of page.matchAll(/(?:href|src|data-(?:front|split|back))="([^"]+)"/g))
    assert.ok(!ref.startsWith('/') && existsSync('website/' + ref), ref)
  for (const [, ref] of read('website/style.css').matchAll(/url\(["']?([^"')]+)/g))
    assert.ok(existsSync('website/' + ref))
  const png = readFileSync(
    'website/' +
      page.match(
        /property="og:image"\s+content="https:\/\/yamiyang\.github\.io\/friday-harness\/([^"]+)"/,
      )[1],
  )
  assert.equal(png.readUInt32BE(16), 1200)
  assert.equal(png.readUInt32BE(20), 630)
})
test('all layers have distinct architecture descriptions, repositories and working install recipes', () => {
  const projects = JSON.parse(read('scripts/site/projects.json'))
  assert.deepEqual(
    projects.map((p) => p.id),
    ['agent', 'being', 'chat'],
  )
  const repositories = { agent: 'friday-harness', being: 'friday-being', chat: 'friday' }
  for (const p of projects) {
    const repo = repositories[p.id]
    assert.equal(p.repo, 'https://github.com/yamiyang/' + repo)
    assert.ok(p.detail.length >= 2 && p.detail.every((pair) => pair.length === 2))
    for (const link of [p.more, p.guide]) assert.ok(link.startsWith(p.repo + '/blob/main/docs/'))
    const product = p.id === 'agent' ? 'harness' : p.id
    assert.equal(p.npm, 'npm install -g friday-' + product + '@next')
    assert.equal(p.scoped, 'npm install -g @kinyo/' + product + '@next')
    const [clone, change, deps, ...rest] = p.cmd.split('\n')
    assert.equal(clone, 'git clone ' + p.repo + '.git')
    assert.equal(change, 'cd ' + repo)
    assert.equal(deps, 'pnpm install --frozen-lockfile --ignore-scripts')
    assert.ok(rest.length)
    for (const line of rest)
      assert.match(
        line,
        /^(pnpm (start|build|desktop|pack:cli)|npm install -g --ignore-scripts .+tgz)$/,
      )
  }
  assert.ok(
    projects[0].cmd.endsWith('npm install -g --ignore-scripts ./dist/npm/kinyo-harness.tgz'),
  )
  const content = JSON.stringify(projects) + read('scripts/site/sections.js')
  for (const word of [
    'end-to-end encrypted',
    'model provider',
    'friday-being start',
    'FRIDAY_API_KEY',
    'ordinary edits run automatically',
    'local terminal',
    'friday chat --trust',
    'friday chat --local',
    'docs/cli.md#terminal-colors',
    'docs/local-body.md',
    'docs/architecture.md',
    'git status',
    'pwd',
    'ls',
  ])
    assert.ok(content.includes(word), word)
  assert.doesNotMatch(content, /\bmock\b/i)
})

test('the committed Muser bundle matches the editable website sources', async () => {
  const { createHash } = await import('node:crypto')
  const { readdirSync } = await import('node:fs')
  const directory = 'scripts/site'
  const files = readdirSync(directory)
    .filter((file) => /\.(js|json)$/.test(file))
    .sort()
  const hash = createHash('sha256')
  for (const file of files) hash.update(read(directory + '/' + file))
  assert.ok(read('website/app.js').startsWith('/*! Friday website ' + hash.digest('hex')))
})

test('the site uses Muser UI navigation and the Muser site entrance', () => {
  assert.ok(read('scripts/site/home.js').includes('new NavigationBarPainter('))
  assert.ok(read('scripts/site/build.mjs').includes('/site/src/entrance.ts'))
  assert.ok(read('scripts/site/machine.js').includes('.pickObject('))
  assert.ok(read('website/assets/mark.svg').includes('#ff4b06'))
})

test('the hero and architecture describe AI life, affect and runtime boundaries in both languages', () => {
  const projects = JSON.parse(read('scripts/site/projects.json'))
  assert.ok(page.includes('会高兴的 AI 生命体'))
  for (const project of projects) {
    assert.equal(project.detail.length, project.id === 'being' ? 4 : 3)
    assert.equal(project.labels.length, project.detail.length)
    if (project.id !== 'being') assert.equal(project.flow.length, 3)
    for (const row of project.flow ?? []) {
      assert.ok(row.length === 1 || row.length === 2)
      for (const label of row) assert.ok(label.length === 2 && label.every(Boolean))
    }
    for (const i of [0, 1]) {
      const summary = project.detail.map((pair) => pair[i]).join(' ')
      for (const term of {
        agent: ['Body', 'Docker', 'SSH'],
        being: ['Critic', 'Psyche', 'introspect'],
        chat: ['Being', 'Chat'],
      }[project.id])
        assert.ok(summary.includes(term), term)
    }
  }
})

test('the Psyche illustration isolates a single pulse and its eight-minute half-life', async () => {
  const { contribution } = await import('../scripts/site/pulse.js')
  assert.equal(contribution('delivered', 0), 7)
  assert.equal(contribution('delivered', 8), 3.5)
  assert.equal(contribution('repeat', 0), 4.375)
  assert.equal(contribution('interrupted', 0), -35)
  assert.equal(contribution('interrupted', 16), -8.75)
})

test('the execution engine is Friday Harness and keeps its canonical deep link', () => {
  const engine = JSON.parse(read('scripts/site/projects.json'))[0]
  assert.equal(engine.name, 'Harness')
  assert.equal(engine.id, 'agent')
  assert.match(page, /Friday — Harness/)
})

test('the published quick start offers both npm previews alongside a source install', () => {
  const bundle = read('website/app.js')
  for (const product of JSON.parse(read('scripts/site/projects.json'))) {
    for (const command of [product.npm, product.scoped]) assert.ok(bundle.includes(command))
  }
  assert.doesNotMatch(bundle, /After the first npm prerelease|预览版发布后/)
})
