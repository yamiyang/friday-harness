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
  assert.deepEqual(tools.map((t) => t.function.name).sort(), [
    'fs_apply_patch',
    'fs_edit',
    'fs_glob',
    'fs_grep',
    'fs_list',
    'fs_read',
    'fs_write',
    'sandbox_exec',
  ])
  assert.match(messages[0].content, /LocalBody/)
  assert.doesNotMatch(JSON.stringify(messages), /Model progress fixture/)
  const last = messages.at(-1)
  const [name, args] = {
    read: ['fs_read', { path: 'note.txt' }],
    write: ['fs_write', { path: 'note.txt', content: 'changed' }],
    clear: ['fs_write', { path: 'note.txt', content: '' }],
    pwd: ['sandbox_exec', { command: 'pwd' }],
    list: ['sandbox_exec', { command: 'ls -1' }],
    status: ['sandbox_exec', { command: 'git status --short' }],
    compound: ['sandbox_exec', { command: 'pwd && echo bad > note.txt' }],
    shell: ['sandbox_exec', { command: 'cat note.txt' }],
    private: ['fs_read', { path: '.env' }],
  }[last.role === 'tool' ? 'read' : last.content]
  return Response.json({
    choices: [
      last.role === 'tool'
        ? {
            finish_reason: 'stop',
            message: { reasoning: 'Model progress fixture', content: last.content },
          }
        : {
            finish_reason: 'tool_calls',
            message: {
              reasoning_content: 'Model progress fixture',
              tool_calls: [
                {
                  type: 'function',
                  id: 'local',
                  function: {
                    name,
                    arguments: JSON.stringify(args),
                  },
                },
              ],
            },
          },
    ],
  })
}
