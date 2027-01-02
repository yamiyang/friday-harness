// Independent Linux acceptance test. The model is synthetic. The worker, HTTP and Docker are real.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { connectRemote } from '@friday/body'
import { createFridaySession } from '@friday/agent'

const cli = process.argv[2] ?? 'packages/cli/bin/friday.mjs'
const image = process.env.FRIDAY_BODY_IMAGE
assert.match(image, /^sha256:[a-f0-9]{64}$/)
const children = []
const list = () =>
  execFileSync('docker', ['ps', '--no-trunc', '-q', '--filter', 'ancestor=' + image], {
    encoding: 'utf8',
  }).trim()
const before = list()
async function start(tenant, port) {
  const scope = { tenant, workspace: 'project', session: 'session', principal: 'user' }
  const token = randomUUID()
  const url = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, [cli, 'worker'], {
    env: {
      PATH: process.env.PATH,
      FRIDAY_BODY_SCOPE: JSON.stringify(scope),
      FRIDAY_BODY_TOKEN: token,
      FRIDAY_BODY_PORT: String(port),
      FRIDAY_BODY_IMAGE: image,
      FRIDAY_BODY_EXEC: '1',
      FRIDAY_TEST_HOST_ONLY: 'secret',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const done = once(child, 'exit')
  children.push({ child, done })
  const [ready] = await Promise.race([once(child.stdout, 'data'), done])
  assert.match(String(ready), /listening/)
  const options = { token, scope, url }
  const body = await connectRemote(options)
  assert.deepEqual(await body.capabilities(scope), [
    'fs.read',
    'fs.write',
    'fs.edit',
    'fs.apply_patch',
    'fs.grep',
    'fs.glob',
    'fs.list',
    'sandbox.exec',
  ])
  const request = (name, args) => {
    const operationId = createHash('sha256').update(randomUUID()).digest('hex')
    return {
      scope: { ...scope, run: randomUUID() },
      bodyId: body.id,
      version: 1,
      operationId,
      manifestDigest: 'b'.repeat(64),
      executionId: operationId + '/1',
      attempt: 1,
      action: { name, args },
    }
  }
  async function call(data) {
    for await (const event of body.execute(data, AbortSignal.timeout(10000))) {
      if (event.type === 'completed') return event.result
      assert.equal(event.type, 'progress')
    }
    assert.fail('missing completion')
  }
  return { options, body, call, request, run: (name, args) => call(request(name, args)) }
}
try {
  const a = await start('a', 17781)
  const b = await start('b', 17782)
  assert.notEqual(a.body.id, b.body.id)
  await assert.rejects(connectRemote({ ...a.options, token: b.options.token }))
  await assert.rejects(connectRemote({ ...a.options, scope: b.options.scope }))
  const path = 'src/a file'
  const content = "hello\n$HOME ' #"
  const write = a.request('fs.write', { path, content })
  assert.equal(await a.call(write), 'written')
  assert.equal((await a.body.inspect(write.executionId)).result, 'written')
  assert.equal(await a.run('fs.read', { path }), content)
  assert.equal(await b.run('fs.read', { path }), 'NOT_FOUND')
  assert.equal((await b.body.inspect(write.executionId)).status, 'unknown')
  await assert.rejects(a.run('fs.read', { path: '../etc/passwd' }))
  const check = await a.run('sandbox.exec', {
    command: `
 set -e
 test "$(id -u)" = 65534
 test "$PWD" = /workspace
 test -z "$FRIDAY_TEST_HOST_ONLY$FRIDAY_BODY_TOKEN$FRIDAY_API_KEY"
 test ! -e /var/run/docker.sock
 test ! -e /sys/class/net/eth0
 grep -q '^CapEff:.*0000000000000000' /proc/self/status
 grep -q '^NoNewPrivs:.*1' /proc/self/status
 grep -q ' / .*ro,' /proc/mounts
 ln -s /etc link
 printf passed`,
  })
  assert.equal(check, 'passed\nexit=0')
  assert.equal(await a.run('fs.read', { path: 'link/passwd' }), 'INVALID_PATH')
  const op = a.request('sandbox.exec', { command: 'printf x >> count' })
  assert.equal(await a.call(op), '\nexit=0')
  assert.equal(await a.call(op), '\nexit=0')
  assert.equal(await a.run('fs.read', { path: 'count' }), 'x')
  let turns = 0
  const app = createFridaySession({
    scope: { ...a.options.scope, run: randomUUID() },
    body: a.body,
    apiKey: 'synthetic',
    model: 'mock',
    baseURL: 'https://mock.invalid',
    stream: false,
    grants: ['fs.read'],
    transport: async (_url, init) => {
      const messages = JSON.parse(init.body).messages
      if (turns++) assert.equal(messages.at(-1).content, content)
      const choice =
        turns === 1
          ? {
              message: {
                tool_calls: [
                  {
                    id: 'c',
                    type: 'function',
                    function: { name: 'fs_read', arguments: JSON.stringify({ path }) },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            }
          : { message: { content: 'verified' }, finish_reason: 'stop' }
      return Response.json({
        choices: [choice],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      })
    },
  })
  assert.equal((await app.send('check')).output, 'verified')
  assert.equal(turns, 2)
  const slow = b.request('sandbox.exec', { command: 'sleep 20' })
  const stream = b.body.execute(slow, AbortSignal.timeout(5000))[Symbol.asyncIterator]()
  assert.equal((await stream.next()).value.type, 'progress')
  await b.body.cancel(slow.executionId)
  assert.equal((await b.body.inspect(slow.executionId)).status, 'cancelled')
  await stream.return()
  console.log(
    'Docker isolation, authentication, scoped I/O, replay, mock model and cancellation passed.',
  )
} finally {
  for (const { child } of children) child.kill('SIGTERM')
  for (const { done } of children) assert.equal((await done)[0], 0)
}
assert.equal(list(), before)
console.log('Both workers removed their containers.')
