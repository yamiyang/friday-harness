import { test, expect, afterEach } from 'vitest'
import { runCLI, type ConsoleIO } from '@friday/cli'

import { LocalBody } from '@friday/body'
import { mkdtempSync, rmSync } from 'node:fs'
let root: string
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})
test('streamed CLI sessions persist local files but isolate conversation history', async () => {
  root = mkdtempSync('.chat-')

  const requests: { messages: { role: string; content: string }[] }[] = []
  const lines = ['write', 'read', '/exit']
  const transcript: string[] = []
  const io: ConsoleIO = {
    interactive: true,
    async openBody({ scope, type, exec }) {
      expect(type).toBe('local')
      const body = new LocalBody({ root, scope, exec })
      return { body, close: () => body.close() }
    },
    env: {
      FRIDAY_BASE_URL: 'https://test.example/v1',
      FRIDAY_API_KEY: 'fixture-key',
      FRIDAY_MODEL: 'demo',
    },
    now: () => 0,
    readConfig: () => undefined,
    saveConfig() {
      throw Error('unexpected write')
    },
    ask: async (prompt) => {
      transcript.push(prompt)
      return lines.shift()
    },
    write: (text) => transcript.push(text),
    error: (text) => transcript.push(text),
    transport: async (_, init) => {
      const req = JSON.parse(String(init!.body))
      requests.push(req)
      const last = req.messages.at(-1)
      const write = last.content === 'write'
      const done = last.role === 'tool'
      const delta = done
        ? { content: last.content }
        : {
            tool_calls: [
              {
                id: 'c1',
                type: 'function',
                function: {
                  name: write ? 'fs_write' : 'fs_read',
                  arguments: JSON.stringify(
                    write ? { path: 'VERSION', content: '2.0.0' } : { path: 'VERSION' },
                  ),
                },
              },
            ],
          }
      const choices = [{ delta, finish_reason: done ? 'stop' : 'tool_calls' }]
      const progress = {
        choices: [{ delta: { reasoning_content: 'Checking project.' }, finish_reason: null }],
      }
      return new Response(
        'data: ' +
          JSON.stringify(progress) +
          '\n\ndata: ' +
          JSON.stringify({ choices }) +
          '\n\ndata: [DONE]\n\n',
        {
          headers: { 'Content-Type': 'text/event-stream' },
        },
      )
    },
  }
  expect(await runCLI(['chat'], io)).toBe(0)
  expect(requests).toHaveLength(4)
  expect(requests[2]!.messages).toEqual([
    { role: 'system', content: expect.stringContaining('LocalBody') },
    { role: 'user', content: 'write' },
    { role: 'assistant', content: 'written' },
    { role: 'user', content: 'read' },
  ])
  const display = transcript.join('')
  expect(display.match(/Checking project[.]/g)).toHaveLength(4)
  expect(display.match(/↳ Result/g)).toHaveLength(2)
  expect(display).toMatch(/↳ Tool.*fs.write[\s\S]*↳ Result.*written[\s\S]*✦ Thinking/)
  expect(display).toMatch(/↳ Tool.*fs.read[\s\S]*↳ Result.*fs.read\n  │ 2.0.0\n/)
  expect(JSON.stringify(requests)).not.toContain('Checking project.')
  expect(transcript.join('')).not.toContain('Approve')
  expect(transcript.join('')).toContain('2.0.0')
  expect(transcript.join('')).not.toContain('fixture-key')
  transcript.length = 0
  expect(await runCLI(['run', 'read', '--json'], io)).toBe(0)
  expect(requests[4]!.messages.map((m) => m.role)).toEqual(['system', 'user'])
  expect(JSON.parse(transcript.join('')).output).toBe('2.0.0')
})

import { readFileSync } from 'node:fs'
test('both workspace commands share a single executable', () => {
  const { bin } = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
  expect(Object.keys(bin).sort()).toEqual(['fridai', 'friday'])
  expect(bin.fridai).toBe(bin.friday)
  expect(readFileSync('packages/cli/' + bin.fridai, 'utf8')).toMatch(/^#!\/usr\/bin\/env node/)
})
