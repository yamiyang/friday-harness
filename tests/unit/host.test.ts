import { test, expect, vi, beforeEach } from 'vitest'
import { serveDocker } from '@friday/body'
const engine = vi.hoisted(() => vi.fn())
const http = vi.hoisted(() => ({
  create: vi.fn(),
  listen: vi.fn(),
  once: vi.fn(),
  close: vi.fn(),
  closeAllConnections: vi.fn(),
}))
vi.mock('node:child_process', () => ({ execFile: engine }))
vi.mock('node:http', () => ({ createServer: http.create }))
const scope = { tenant: 't', principal: 'p', workspace: 'w', session: 's' }
const token = 'A'.repeat(40)
const env = {
  FRIDAY_BODY_TOKEN: token,
  FRIDAY_BODY_SCOPE: JSON.stringify(scope),
  FRIDAY_BODY_IMAGE: 'sha256:' + 'a'.repeat(64),
  FRIDAY_API_KEY: 'not-for-docker',
}
const container = '3'.repeat(64)
beforeEach(() => {
  vi.resetAllMocks()
  http.create.mockReturnValue(http)
  http.listen.mockImplementation((_port, _address, cb) => cb())
  engine.mockImplementation((_file, _args, _opts, cb) => cb(null, container))
})
const hello = { scope, method: 'connect', version: 1 }
async function request(data: unknown = hello, change: object = {}) {
  const value = typeof data === 'string' ? data : JSON.stringify(data)
  const span = Buffer.from(value)
  const req = {
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    url: '/v1/body',
    method: 'POST',
    async *[Symbol.asyncIterator]() {
      yield span.subarray(0, 5)
      yield span.subarray(5)
    },
    ...change,
  }
  const res = { writeHead: vi.fn(), end: vi.fn() }
  await http.create.mock.calls[0]![1](req, res)
  return { code: res.writeHead.mock.calls[0]![0], out: res.end.mock.calls[0]![0] }
}
test('bind loopback only and scrub the Docker environment at launch and cleanup', async () => {
  const host = await serveDocker(env)
  expect(http.listen).toHaveBeenCalledWith(8787, '127.0.0.1', expect.any(Function))
  expect(engine.mock.calls[0]![0]).toBe('docker')
  expect(engine.mock.calls[0]![2]).toMatchObject({ shell: false, timeout: 30000, maxBuffer: 24576 })
  expect(Object.keys(engine.mock.calls[0]![2].env)).toEqual(['PATH'])
  const { code, out } = await request()
  expect(code).toBe(200)
  expect(JSON.parse(out).tools).toEqual(['fs.read', 'fs.write'])
  expect(out).not.toContain(token)
  expect(out).not.toContain('not-for-docker')
  await host.close()
  expect(http.close).toHaveBeenCalledOnce()
  expect(http.closeAllConnections).toHaveBeenCalledOnce()
  expect(engine.mock.calls.at(-1)![1]).toEqual(['rm', '-f', container])
})
test('permit explicit exec opt-in on another loopback port', async () => {
  const host = await serveDocker({ ...env, FRIDAY_BODY_EXEC: '1', FRIDAY_BODY_PORT: '9003' })
  expect(host.port).toBe(9003)
  expect(JSON.parse((await request()).out).tools).toContain('sandbox.exec')
  await host.close()
})
test.each([
  { FRIDAY_BODY_TOKEN: undefined },
  { FRIDAY_BODY_PORT: '-1' },
  { FRIDAY_BODY_PORT: '65536' },
  { FRIDAY_BODY_PORT: 'foo' },
  { FRIDAY_BODY_SCOPE: undefined },
  { FRIDAY_BODY_SCOPE: '{}' },
  { FRIDAY_BODY_IMAGE: undefined },
])('invalid settings %# never start Docker', async (change) => {
  await expect(serveDocker({ ...env, ...change })).rejects.toThrow()
  expect(engine).not.toHaveBeenCalled()
})
test.each([
  ['{', {}],
  ['x'.repeat(200000), {}],
  [hello, { headers: {} }],
  [hello, { headers: { 'content-type': 'application/json' } }],
  [hello, { method: 'GET' }],
  [hello, { url: '/' }],
])('malformed or unauthorized HTTP request %# is opaque', async (data, change) => {
  await serveDocker(env)
  expect(await request(data, change)).toEqual({ code: 403, out: 'DENIED' })
  expect(engine).toHaveBeenCalledOnce()
})
test('port conflict removes the container', async () => {
  http.listen.mockImplementation(() => http.once.mock.calls[0]![1](Error('conflict')))
  await expect(serveDocker(env)).rejects.toThrow('conflict')
  expect(engine.mock.calls.at(-1)![1]).toEqual(['rm', '-f', container])
})
test('Docker errors are opaque', async () => {
  engine.mockImplementationOnce((_file, _args, _opts, cb) => cb(Error('secret')))
  await expect(serveDocker(env)).rejects.toThrow('DOCKER_ERROR')
  expect(http.listen).not.toHaveBeenCalled()
})
