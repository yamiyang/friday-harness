// Only called by the isolated Linux fixture. No live model endpoint is used.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { connectDocker, connectSSH } from '@friday/body'

const target = 'friday-ci-target'
const scope = { tenant: 't', workspace: 'w', session: randomUUID(), principal: 'p' }
const image = process.env.FRIDAY_BODY_IMAGE
const options = { scope, image, exec: true }
const list = () =>
  execFileSync('docker', ['ps', '-q', '--no-trunc', '--filter', 'ancestor=' + image], {
    encoding: 'utf8',
  }).trim()
const before = list()
const temps = () =>
  readdirSync('/tmp')
    .filter((s) => s.startsWith('friday.'))
    .sort()
const existing = temps()
const a = await connectDocker(options)
try {
  const b = await connectSSH({ ...options, target })
  try {
    async function run({ body }, name, args) {
      const operationId = createHash('sha256').update(randomUUID()).digest('hex')
      const req = {
        bodyId: body.id,
        scope: { ...scope, run: randomUUID() },
        version: 1,
        operationId,
        attempt: 1,
        executionId: operationId + '/1',
        manifestDigest: operationId,
        action: { name, args },
      }
      for await (const part of body.execute(req, AbortSignal.timeout(10000))) {
        if (part.type === 'completed') {
          assert.equal((await body.inspect(req.executionId)).result, part.result)
          return part.result
        }
        assert.equal(part.type, 'progress')
      }
      assert.fail('missing result')
    }
    const path = 'src/spaced name.txt'
    const content = "Hello 世界\n$HOME ' >&"
    assert.equal(await run(b, 'fs.write', { path, content }), 'written')
    assert.equal(await run(b, 'fs.read', { path }), content)
    assert.equal(await run(a, 'fs.read', { path }), 'NOT_FOUND')
    for (const channel of [a, b])
      assert.equal(
        await run(channel, 'sandbox.exec', { command: 'id -u; pwd' }),
        '65534\n/workspace\n\nexit=0',
      )
  } finally {
    await b.close()
  }
} finally {
  await a.close()
}
assert.equal(list(), before)
assert.deepEqual(temps(), existing)
console.log('Local Docker and real SSH passed scoped file, command, receipt and cleanup checks.')

const home = mkdtempSync('/tmp/fridai-managed-')
let requests = 0
const server = createServer(async (req, res) => {
  let buf = ''
  for await (const part of req) buf += part
  const data = JSON.parse(buf)
  assert.equal(data.model, 'mock')
  const last = data.messages.at(-1)
  const done = last.role === 'tool'
  if (done) assert.equal(last.content, 'NOT_FOUND')
  requests++
  const choice = done
    ? { message: { content: 'verified' }, finish_reason: 'stop' }
    : {
        message: {
          tool_calls: [
            {
              id: 'c',
              type: 'function',
              function: { name: 'fs_read', arguments: '{"path":"absent"}' },
            },
          ],
        },
        finish_reason: 'tool_calls',
      }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ choices: [choice], usage: { prompt_tokens: 8, completion_tokens: 3 } }))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    FRIDAY_API_KEY: 'synthetic',
    FRIDAY_MODEL: 'mock',
    FRIDAY_BASE_URL: 'http://127.0.0.1:' + server.address().port,
  }
  const cli = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [process.argv[2], ...args], {
        env,
        timeout: 50000,
      })
    ).stdout
  await cli('body', 'add', 'lab', '--ssh', target)
  await cli('body', 'use', 'lab')
  for (const flags of [[], ['--docker'], ['--ssh', target]]) {
    const r = JSON.parse(await cli('run', 'read', '--json', ...flags))
    assert.equal(r.output, 'verified')
    assert.equal(list(), before)
    assert.deepEqual(temps(), existing)
  }
  assert.equal(requests, 6)
  console.log(
    'Packaged CLI passed saved SSH, direct SSH and local Docker with a loopback mock model.',
  )
} finally {
  server.close()
  rmSync(home, { recursive: true, force: true })
}
