// Muser Three is developed in the Muser monorepo. Use its own pinned build tools.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
const root = resolve(process.argv[2])
const three = root + '/packages/muser-three'
const require = createRequire(three + '/package.json')
const esbuild = require('esbuild')
const hash = createHash('sha256')
for (const file of readdirSync('scripts/site')
  .filter((f) => /\.(js|json)$/.test(f))
  .sort())
  hash.update(readFileSync('scripts/site/' + file))
esbuild.buildSync({
  entryPoints: ['scripts/site/app.js'],
  alias: {
    'muser-ui/navigation': root + '/packages/muser-ui/src/navigation.ts',
    'muser-entrance': root + '/site/src/entrance.ts',
    'muser-text': root + '/packages/muser-text/dist/index.js',
    'muser-three': three + '/src/index.ts',
    muser: root + '/dist/index.js',
  },
  nodePaths: [three + '/node_modules'],
  bundle: true,
  target: 'es2021',
  minify: true,
  supported: { 'template-literal': false },
  banner: {
    js: '/*! Friday website ' + hash.digest('hex') + ' | Muser + Three.js | See credits.txt */',
  },
  outfile: 'website/app.js',
})
writeFileSync(
  'website/assets/credits.txt',
  'Muser, Muser Text, Muser UI, Muser site entrance and Muser Three (ISC)\nhttps://github.com/yamiyang/muser\nhttps://github.com/yamiyang/muser-ui\nCopyright ymssx and YAMI\n\n' +
    'Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.\n\nThree.js\n' +
    readFileSync(three + '/node_modules/three/LICENSE', 'utf8'),
)
