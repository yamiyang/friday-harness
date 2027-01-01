import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// Limit tags to ordered release channels. A stale run must never roll a channel back.
function order(version) {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(version)
  if (!match) throw Error('Unsupported release version: ' + version)
  return (
    match[1] +
    '.' +
    match[2] +
    '.' +
    match[3] +
    '.' +
    (match[4] ?? 'stable') +
    '.' +
    (match[5] ?? '0')
  )
}

export async function release({ name, version }, tag, request, publish) {
  if (tag !== 'v' + version) throw Error('Release tag must match package.json')
  if (!/^@kinyo\/(harness|being|chat)$/.test(name)) throw Error('Unexpected package')
  const target = order(version)
  const channel = version.includes('-') ? 'next' : 'latest'
  const pending = []
  // Check the entire pair before the first irreversible operation.
  for (const id of [name, name.replace('@kinyo/', 'friday-')]) {
    const path = './dist/npm/' + id.replace('@kinyo/', 'kinyo-') + '.tgz'
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json']))
    if (manifest.name !== id || manifest.version !== version) throw Error('Wrong archive: ' + path)
    const url = 'https://registry.npmjs.org/' + id.replace('/', '%2F')
    const response = await request(url)
    if (response.status !== 404) {
      if (!response.ok) throw Error('npm registry returned ' + response.status)
      const registry = await response.json()
      const current = registry['dist-tags'][channel]
      if (current && order(current).localeCompare(target, 'en', { numeric: true }) > 0)
        throw Error('Refusing to replace newer ' + channel + ' for ' + id)
      const existing = registry.versions[version]
      if (existing) {
        const digest = 'sha512-' + createHash('sha512').update(readFileSync(path)).digest('base64')
        if (existing.dist.integrity !== digest) throw Error('Registry integrity mismatch for ' + id)
        continue
      }
    }
    pending.push(path)
  }
  for (const path of pending)
    await publish(['publish', path, '--access', 'public', '--tag', channel, '--ignore-scripts'])
}
