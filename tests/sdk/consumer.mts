import assert from 'node:assert/strict'
import {
  createFridaySession,
  openAICompatible,
  type ModelProvider,
  type Plugin,
  type ChatInput,
  type FridayOptions,
} from '@kinyo/harness'
import { LocalBody, needsReview } from '@kinyo/harness/body'
import {
  createClient,
  createHttpServer,
  createRpc,
  createTasks,
  discover,
  httpTransport,
  memoryTasks,
  type AgentCard,
} from '@kinyo/harness/a2a'
assert.equal(typeof LocalBody, 'function')
assert.equal(typeof needsReview, 'function')

// This project is compiled outside the workspace. It has no source aliases.
const notes = new Map<string, string>()
const seen: ChatInput[] = []
let disposed = 0
const plugin: Plugin = {
  name: 'memory',
  version: '1',
  setup() {
    return {
      contextProviders: [
        {
          name: 'index',
          version: '1',
          provide: () => [{ id: 'ids', content: [...notes.keys()].join(',') }],
        },
      ],
      toolProviders: [
        {
          name: 'notes',
          version: '1',
          tools: [
            {
              name: 'note.save',
              fields: ['key', 'value'],
              write: true,
              approval: true,
              execute({ key, value }) {
                notes.set(key, value)
                return 'saved'
              },
            },
            {
              name: 'note.read',
              fields: ['key'],
              write: false,
              approval: false,
              execute({ key }) {
                return notes.get(key) ?? 'absent'
              },
            },
          ],
        },
      ],
      dispose() {
        disposed++
      },
    }
  },
}
const provider: ModelProvider = {
  async *generate(input) {
    seen.push(input)
    const reply = input.history.length
      ? { kind: 'text' as const, text: input.history[0].result }
      : input.user === 'save'
        ? {
            kind: 'tool' as const,
            action: { name: 'note.save', args: { key: 'color', value: 'blue' } },
          }
        : {
            kind: 'tool' as const,
            action: { name: 'note.read', args: { key: 'color' } as Record<string, string> },
          }
    yield { type: 'completed', usage: 1, reply }
  },
}
const agent = createFridaySession({
  provider,
  plugins: [plugin],
  grants: ['note.save', 'note.read'],
})
const saved = await agent.send('save', async (action) => action.name === 'note.save')
assert.equal(saved.output, 'saved')
assert.equal(seen[0].context?.includes('color'), false)
assert.match(seen[1].context!, /color/)
assert.equal((await agent.send('read')).output, 'blue')
assert.equal(disposed, 2)
const legacy: FridayOptions = {
  baseURL: 'https://mock.invalid',
  apiKey: 'fixture',
  model: 'test',
  transport: async () =>
    Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'compatible' } }] }),
}
assert.equal((await createFridaySession(legacy).send('hello')).output, 'compatible')

assert.equal(
  (await createFridaySession({ provider: openAICompatible(legacy) }).send('hello')).output,
  'compatible',
)

const card: AgentCard = {
  name: 'Consumer',
  description: 'Offline',
  version: '1',
  supportedInterfaces: [
    { url: 'https://mock.invalid/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
  ],
  capabilities: { streaming: true },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [{ id: 'chat', name: 'Chat', description: 'Talk', tags: ['chat'] }],
}
const tasks = createTasks({
  store: memoryTasks(),
  inputModes: card.defaultInputModes,
  async *executor({ principal }) {
    yield { artifact: { artifactId: 'a', parts: [{ text: principal }] } }
    yield { state: 'TASK_STATE_COMPLETED' }
  },
})
const send = createHttpServer({ rpc: createRpc(tasks), card, authenticate: () => 'peer' })
const { url } = await discover('https://mock.invalid', { send })
const { task } = await createClient(httpTransport({ url, send })).send({
  message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
})
assert.deepEqual(task?.artifacts?.[0]?.parts, [{ text: 'peer' }])
