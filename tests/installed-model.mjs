// Preloaded only into the isolated npm installation check. No sockets or real provider.
import assert from 'node:assert/strict'
Object.assign(process.env, {
  FRIDAY_BASE_URL: 'https://fixture.invalid/v1',
  FRIDAY_MODEL: 'scripted',
  FRIDAY_API_KEY: 'test-only',
})
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://fixture.invalid/v1/chat/completions')
  const { messages, tools } = JSON.parse(init.body)
  assert.deepEqual(tools.map((t) => t.function.name).sort(), ['fs_read', 'fs_write'])
  assert.match(messages[0].content, /LocalBody/)
  const last = messages.at(-1)
  const write = last.content === 'write'
  const args = write ? { path: 'note.txt', content: 'changed' } : { path: 'note.txt' }
  return Response.json({
    choices: [
      last.role === 'tool'
        ? {
            finish_reason: 'stop',
            message: { content: last.content },
          }
        : {
            finish_reason: 'tool_calls',
            message: {
              tool_calls: [
                {
                  type: 'function',
                  id: 'local',
                  function: {
                    name: write ? 'fs_write' : 'fs_read',
                    arguments: JSON.stringify(args),
                  },
                },
              ],
            },
          },
    ],
  })
}
