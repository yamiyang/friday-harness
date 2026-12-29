import { test, expect } from 'vitest'
import { runCLI, type ConsoleIO } from '@friday/cli'

test('streamed CLI turns preserve approved files inside one chat and isolate the next command', async () => {
  const requests: { messages: { role: string; content: string }[] }[] = []
  const lines = ['write', 'yes', 'read', '/exit']
  const transcript: string[] = []
  const io: ConsoleIO = {
    interactive: true,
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
      return new Response('data: ' + JSON.stringify({ choices }) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  }
  expect(await runCLI(['chat'], io)).toBe(0)
  expect(requests).toHaveLength(4)
  expect(requests[2]!.messages).toEqual([
    { role: 'system', content: expect.stringContaining('Mock Body') },
    { role: 'user', content: 'write' },
    { role: 'assistant', content: 'written:1' },
    { role: 'user', content: 'read' },
  ])
  expect(transcript.join('')).toContain('2.0.0')
  expect(transcript.join('')).not.toContain('fixture-key')
  transcript.length = 0
  expect(await runCLI(['run', 'read', '--json'], io)).toBe(0)
  expect(requests[4]!.messages.map((m) => m.role)).toEqual(['system', 'user'])
  expect(JSON.parse(transcript.join('')).output).toBe('1.0.1')
})

import { readFileSync } from 'node:fs'
test('both workspace commands share a single executable', () => {
  const { bin } = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
  expect(Object.keys(bin).sort()).toEqual(['fridai', 'friday'])
  expect(bin.fridai).toBe(bin.friday)
  expect(readFileSync('packages/cli/' + bin.fridai, 'utf8')).toMatch(/^#!\/usr\/bin\/env node/)
})
