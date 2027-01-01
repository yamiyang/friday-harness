// Serve the behaviors that the official A2A TCK selects by message ID prefix.
// Run after pnpm build. See docs/a2a.md.
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createHttpServer,
  createRpc,
  createTasks,
  memoryTasks,
} from '../packages/a2a/dist/index.js'

const port = Number(process.argv[2] ?? 9999)
const url = 'http://127.0.0.1:' + port
const card = {
  name: 'Friday TCK agent',
  description: 'Scripted agent for protocol checks',
  version: '1',
  supportedInterfaces: [{ url: url + '/', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [{ id: 'tck', name: 'TCK', description: 'Scripted replies', tags: ['tck'] }],
}
const working = { state: 'TASK_STATE_WORKING' }
const done = { state: 'TASK_STATE_COMPLETED' }
const artifact = (part, extra) => ({ artifact: { artifactId: 'a', parts: [part] }, ...extra })
const file = { raw: 'dGNr', filename: 'output.txt', mediaType: 'text/plain' }
const link = {
  url: 'https://example.com/output.txt',
  filename: 'output.txt',
  mediaType: 'text/plain',
}
const scripts = {
  'tck-message-response': [{ ...done, parts: [{ text: 'Direct message response' }] }],
  'tck-artifact-text': [artifact({ text: 'Generated text content' }), done],
  'tck-artifact-file-url': [artifact(link), done],
  'tck-artifact-file': [artifact(file), done],
  'tck-artifact-data': [artifact({ data: { key: 'value', count: 42 } }), done],
  'tck-input-required': [{ state: 'TASK_STATE_INPUT_REQUIRED' }],
  'tck-reject-task': [{ state: 'TASK_STATE_REJECTED', parts: [{ text: 'rejected' }] }],
  'tck-stream-001': [working, artifact({ text: 'Stream hello from TCK' }), done],
  'tck-stream-002': [done],
  'tck-stream-003': [working, artifact({ text: 'Stream task lifecycle' }), done],
  'tck-stream-ordering-001': [working, artifact({ text: 'Ordered output' }), done],
  'tck-stream-artifact-text': [working, artifact({ text: 'Streamed text content' }), done],
  'tck-stream-artifact-file': [working, artifact(file), done],
  'tck-stream-artifact-chunked': [
    working,
    artifact({ text: 'chunk-1 ' }),
    artifact({ text: 'chunk-2' }, { append: true, lastChunk: true }),
    done,
  ],
  'test-resubscribe-message-id': [working, 10000, done],
}
async function* executor({ message, signal }) {
  const key = Object.keys(scripts).find((prefix) => message.messageId.startsWith(prefix))
  const script = scripts[key] ?? [
    { state: 'TASK_STATE_COMPLETED', parts: [{ text: 'Hello from TCK' }] },
  ]
  for (const step of script)
    if (typeof step === 'number') await delay(step, undefined, { signal })
    else yield step
}
// The TCK repeats equal messages and expects separate tasks, so redelivery lookup is off here.
const store = { ...memoryTasks(), find: () => [] }
const tasks = createTasks({ executor, store, inputModes: card.defaultInputModes })
const handle = createHttpServer({
  rpc: createRpc(tasks, {
    direct: ({ message }) => message.messageId.startsWith('tck-message-response-'),
  }),
  card,
  authenticate: () => 'tck',
})

createServer(async (incoming, outgoing) => {
  const control = new AbortController()
  outgoing.once('close', () => control.abort())
  const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD'
  const request = new Request(new URL(incoming.url, url), {
    method: incoming.method,
    headers: incoming.headers,
    signal: control.signal,
    ...(hasBody && { body: Readable.toWeb(incoming), duplex: 'half' }),
  })
  const response = await handle(request)
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing).catch(() => {})
  else outgoing.end()
}).listen(port, '127.0.0.1', () => console.log('Listening on ' + url))
