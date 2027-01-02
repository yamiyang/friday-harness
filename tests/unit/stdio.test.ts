import { beforeEach, test, expect, vi } from 'vitest'
import { serveStdio } from '@friday/body'
const engine = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile: engine }))
const scope = { tenant: 't', workspace: 'w', session: 's', principal: 'p' }
const init = { scope, image: 'sha256:' + 'a'.repeat(64), version: 1, exec: true }
const hello = { scope, version: 1, method: 'connect' }
const line = (data: unknown) => JSON.stringify(data) + '\n'
beforeEach(() => {
  engine.mockReset()
  engine.mockImplementation((_cmd, _args, _opts, cb) => cb(null, '1'.repeat(64)))
})
async function* stream(...values: string[]) {
  for (const v of values) yield Buffer.from(v)
}
test('fragmented and coalesced input is bounded, ordered and torn down on EOF', async () => {
  const send = vi.fn()
  const data =
    line(init) +
    line({ seq: 1, request: hello }) +
    line({ seq: 2, request: { ...hello, method: 'other' } })
  await serveStdio(stream(data.slice(0, 15), data.slice(15)), { write: send })
  expect(send).toHaveBeenCalledTimes(2)
  expect(JSON.parse(send.mock.calls[0]![0])).toMatchObject({
    seq: 1,
    value: {
      tools: [
        'fs.read',
        'fs.write',
        'fs.edit',
        'fs.apply_patch',
        'fs.grep',
        'fs.glob',
        'fs.list',
        'sandbox.exec',
      ],
    },
  })
  expect(JSON.parse(send.mock.calls[1]![0])).toEqual({ seq: 2, error: 'DENIED' })
  expect(engine.mock.calls.at(-1)![1]).toEqual(['rm', '-f', '1'.repeat(64)])
})
test('truncated sessions are removed', async () => {
  await expect(serveStdio(stream(line(init), '{"seq":'), { write: vi.fn() })).rejects.toThrow(
    'BAD_FRAME',
  )
  expect(engine.mock.calls.at(-1)![1][0]).toBe('rm')
})
test.each([line({ ...init, version: 0 }), line({ ...init, exec: '1' }), 'x'.repeat(196609), '{\n'])(
  'reject invalid bootstrap %# before Docker',
  async (value) => {
    await expect(serveStdio(stream(value), { write: vi.fn() })).rejects.toThrow()
    expect(engine).not.toHaveBeenCalled()
  },
)
test('EOF before bootstrap has no effects', async () => {
  await serveStdio(stream(), { write: vi.fn() })
  expect(engine).not.toHaveBeenCalled()
})
test('an oversized complete line is rejected before parsing', async () => {
  await expect(serveStdio(stream(' '.repeat(196609) + '\n'), { write: vi.fn() })).rejects.toThrow(
    'BAD_FRAME',
  )
})
