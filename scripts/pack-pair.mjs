// Build both tarballs from one staged implementation. The workspace stays private.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

export function packPair(stage, manifest, standalone) {
  const output = resolve('dist/npm')
  mkdirSync(output, { recursive: true })
  const alias = mkdtempSync(join(tmpdir(), 'friday-entry-'))
  const pack = (cwd, pkg) => {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
    const files = JSON.parse(
      execFileSync(
        'npm',
        ['pack', '--offline', '--json', '--ignore-scripts', '--pack-destination', output],
        { cwd, encoding: 'utf8' },
      ),
    )
    const versioned = join(output, files[0].filename)
    const dest = join(output, pkg.name.replace('@', '').replace('/', '-') + '.tgz')
    copyFileSync(versioned, dest)
    rmSync(versioned)
    return dest
  }
  try {
    const { name, version, engines, repository, license, description } = manifest
    const [bin] = Object.keys(manifest.bin)
    const publishConfig = { access: 'public' }
    const modules = Object.keys(manifest.exports)
    const main = pack(stage, {
      ...manifest,
      publishConfig,
      exports: { ...manifest.exports, './cli': './' + manifest.bin[bin] },
    })
    copyFileSync(main, standalone)
    const exports = { './cli': './cli.mjs' }
    writeFileSync(
      join(alias, 'cli.mjs'),
      '#!/usr/bin/env node\nimport ' + JSON.stringify(name + '/cli') + '\n',
      { mode: 0o755 },
    )
    for (const sub of modules) {
      const base = sub === '.' ? 'index' : sub.slice(2)
      const source = 'export * from ' + JSON.stringify(name + sub.slice(1)) + '\n'
      for (const ext of ['.js', '.d.ts']) writeFileSync(join(alias, base + ext), source)
      exports[sub] = { types: './' + base + '.d.ts', default: './' + base + '.js' }
    }
    copyFileSync(join(stage, 'README.md'), join(alias, 'README.md'))
    pack(alias, {
      name: name.replace('@kinyo/', 'friday-'),
      version,
      type: 'module',
      description,
      engines,
      repository,
      license,
      publishConfig,
      bin: { [bin]: 'cli.mjs' },
      exports,
      dependencies: { [name]: version },
    })
  } finally {
    rmSync(alias, { recursive: true, force: true })
  }
}
