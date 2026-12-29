import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
const page = () => readFileSync('website/index.html', 'utf8')
test('the site works under the repository subpath without runtime dependencies', () => {
  const html = page()
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const [, ref] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (ref.startsWith('#')) assert.ok(ids.includes(ref.slice(1)), ref)
    else if (!ref.startsWith('https://')) {
      assert.ok(!ref.startsWith('/') && existsSync('website/' + ref), ref)
    }
  }
  assert.match(html, /href="#quickstart"/)
  assert.match(html, /href="#demo"/)
  assert.doesNotMatch(html, /<(?:script|img)[^>]+src="https?:/)
})
test('the install guide uses a single verified pre-release and supported CLI commands', () => {
  const html = page()
  const match = html.match(
    /npm install -g --ignore-scripts https:\/\/github.com\/yamiyang\/friday\/releases\/download\/(ci-\d+)\/fridai.tgz/,
  )
  assert.ok(match)
  assert.ok(html.includes('releases/tag/' + match[1]))
  for (const cmd of ['friday init', 'friday chat --ssh dev-server', 'friday chat --docker'])
    assert.ok(html.includes(cmd), cmd)
  assert.doesNotMatch(html, /\bmock\b/i)
  const cli = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
  assert.ok(html.includes('v' + cli.version + '<'))
  assert.match(html, /data-example="local">friday chat</)
  assert.match(html, /friday chat --local/)
  assert.match(html, /docs\/local-body\.md/)
  assert.match(html, /FRIDAY_API_KEY/)
  assert.doesNotMatch(html, /npm (?:install|i) -g frida[iy]\b/)
})
test('social previews, fonts and handbook links have matching files', () => {
  const html = page()
  const image = html.match(
    /property="og:image"\s+content="https:\/\/yamiyang\.github\.io\/friday\/([^"]+)"/,
  )
  assert.ok(image)
  const png = readFileSync('website/' + image[1])
  assert.equal(png.readUInt32BE(16), 1200)
  assert.equal(png.readUInt32BE(20), 630)
  const css = readFileSync('website/style.css', 'utf8')
  for (const [, asset] of css.matchAll(/url\(["']?([^"')]+)["']?\)/g))
    assert.ok(existsSync('website/' + asset), asset)
  const docs = [...html.matchAll(/blob\/main\/(docs\/[^"#]+)/g)].map((m) => m[1])
  assert.ok(docs.includes('docs/architecture.md'))
  for (const doc of docs) assert.ok(existsSync(doc), doc)
})
test('the tutorial distinguishes ordinary edits from sensitive actions and trust', () => {
  const html = page().replace(/\s+/g, ' ')
  assert.ok(html.includes('friday chat --trust'))
  assert.match(html, /ordinary edits run automatically/i)
  assert.match(html, /local terminal/i)
  assert.doesNotMatch(html, /review every write|review the write|approve [^?]*hello\.txt\?/i)
  assert.match(html, /fs\.write<\/em> → package\.json\?/)
})
test('the demo distinguishes model activity from a tool and describes automatic inspections', () => {
  const html = page()
  assert.ok(html.includes('✦ Thinking…'))
  assert.ok(html.includes('↳ Tool'))
  for (const cmd of ['ls', 'pwd', 'git status'])
    assert.ok(html.includes('<code>' + cmd + '</code>'))
  assert.ok(html.includes('docs/cli.md#terminal-colors'))
})

test('the simulated session includes a progress update and an approval-only result', () => {
  const html = page()
  assert.ok(html.includes('Preparing the manifest.'))
  const success = html.match(/<template id="approved">([\s\S]+?)<\/template>/)
  assert.ok(success)
  assert.match(success[1], /↳ Result.+written[\s\S]+● Friday/)
  assert.match(html, /id="outcome" aria-live="polite"/)
})
