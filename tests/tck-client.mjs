// Exercise the public client against the TCK's independent scripted Python agent.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createClient, discover, httpTransport } from '../packages/a2a/dist/index.js'
const origin = 'http://127.0.0.1:' + Number(process.argv[2] ?? 9999)
const send = (request) => {
  assert.equal(new URL(request.url).origin, origin)
  return fetch(request)
}
const { url, tenant } = await discover(origin, { send })
const peer = createClient(httpTransport({ url, send }), tenant)
const request = (prefix) => ({
  message: {
    role: 'ROLE_USER',
    messageId: 'tck-' + prefix + '-' + randomUUID(),
    parts: [{ text: 'Test message' }],
  },
})
if (process.argv.includes('--direct')) {
  const direct = await peer.send(request('message-response'))
  assert.equal(direct.message.parts[0].text, 'Direct message response')
  console.log('PASS direct Message')
}
const { task } = await peer.send(request('artifact-text'))
assert.equal(task.status.state, 'TASK_STATE_COMPLETED')
assert.equal(task.artifacts[0].parts[0].text, 'Generated text content')
const current = await peer.get(task.id, 0)
assert.equal(current.id, task.id)
assert.equal(current.history?.length ?? 0, 0)
const events = []
for await (const event of peer.stream(request('stream-001'))) events.push(event)
assert.equal(events.at(-1).statusUpdate.status.state, 'TASK_STATE_COMPLETED')
console.log('PASS Python TCK peer discovery, artifact, history and streaming')
