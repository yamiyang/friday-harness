import { test, expect, vi } from 'vitest'
import { startDocker } from '@friday/body'

const image = 'sha256:' + '1'.repeat(64)
const id = 'a'.repeat(64)
const read = { name: 'fs.read', args: { path: 'src/a b' } }
const signal = new AbortController().signal
type Runner = Parameters<typeof startDocker>[2]
function fixture() {
  const driver = vi.fn(async (_args: string[]) => '').mockResolvedValueOnce(id + '\n')
  const runner = vi.fn(
    async (_args: string[], _signal: AbortSignal): Promise<Awaited<ReturnType<Runner>>> => ({
      output: 'output',
      code: 0,
    }),
  )
  return { driver, runner, open: () => startDocker(image, driver, runner) }
}
test('only an immutable local Docker image may be launched', async () => {
  for (const ref of ['--privileged', 'latest', image + '\n', 'sha256:abc']) {
    const { driver, runner } = fixture()
    await expect(async () => startDocker(ref, driver, runner)).rejects.toThrow('INVALID_IMAGE')
    expect(driver).not.toHaveBeenCalled()
  }
})
test('one disposable, bounded non-root workspace persists across operations', async () => {
  const { driver, runner, open } = fixture()
  const box = await open()
  const args = driver.mock.calls[0]![0]
  expect(args).toEqual([
    'run',
    '--detach',
    '--rm',
    '--pull=never',
    '--network=none',
    '--read-only',
    '--user=65534:65534',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=64',
    '--memory=256m',
    '--memory-swap=256m',
    '--cpus=1',
    '--log-driver=none',
    '--tmpfs=/workspace:rw,nosuid,nodev,noexec,size=64m,uid=65534,gid=65534,mode=0700',
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777',
    '--workdir=/workspace',
    '--entrypoint=/bin/sleep',
    image,
    '3600',
  ])
  await expect(box.run(read, signal)).resolves.toBe('output')
  const content = "a\n$HOME ' foo"
  await box.run({ name: 'fs.write', args: { path: '-v', content } }, signal)
  await box.run({ name: 'sandbox.exec', args: { command: 'echo ok' } }, signal)
  const commands = runner.mock.calls.map(([argv]) => argv)
  for (const cmd of commands) expect(cmd.slice(0, 4)).toEqual(['exec', id, '/bin/sh', '-c'])
  expect(commands[0]!.at(-1)).toBe('src/a b')
  expect(commands[1]!.slice(-2)).toEqual(['-v', content])
  expect(commands[1]![4]).not.toContain(content)
  expect(commands[2]!.at(-1)).toBe('echo ok')
  await box.close()
  await box.close()
  expect(driver.mock.calls[1]![0]).toEqual(['rm', '-f', id])
  await expect(box.run(read, signal)).rejects.toThrow('SANDBOX_CLOSED')
  expect(driver).toHaveBeenCalledTimes(2)
  expect(runner).toHaveBeenCalledTimes(3)
})
test('reject unrecognized engine responses before exec', async () => {
  const driver = vi.fn(async () => '--help')
  await expect(startDocker(image, driver, vi.fn())).rejects.toThrow('DOCKER_START')
})
const reap = ['exec', id, '/bin/sh', '-c', 'kill -9 -1']
test.each(['cancelled', 'engine error'])(
  'after %s nothing keeps running and the workspace survives',
  async (why) => {
    const { driver, runner, open } = fixture()
    const box = await open()
    if (why === 'cancelled') runner.mockRejectedValueOnce(Error('private'))
    else runner.mockResolvedValueOnce({ output: 'private', code: 1 })
    await expect(box.run(read, signal)).rejects.toThrow(/^SANDBOX_FAILED$/)
    expect(driver.mock.calls.at(-1)![0]).toEqual(reap)
    expect(await box.run(read, signal)).toBe('output')
  },
)
test('a command over its limit returns what it wrote, stops in the container and keeps the files', async () => {
  const { driver, runner, open } = fixture()
  const box = await open()
  runner.mockResolvedValueOnce({ output: 'half', code: 124, stopped: 'ran longer than 10 minutes' })
  const result = await box.run({ name: 'sandbox.exec', args: { command: 'make' } }, signal)
  expect(result).toMatch(/^half\n\[Stopped: .*10 minutes.*\]\nexit=124$/)
  expect(driver.mock.calls.at(-1)![0]).toEqual(reap)
  expect(await box.run(read, signal)).toBe('output')
})
test('a container that no longer answers is removed', async () => {
  for (const removal of [async () => '', async () => Promise.reject(Error('gone'))]) {
    const { driver, runner, open } = fixture()
    const box = await open()
    runner.mockRejectedValueOnce(Error('private'))
    driver.mockRejectedValueOnce(Error('not running')).mockImplementationOnce(removal)
    await expect(box.run(read, signal)).rejects.toThrow('SANDBOX_FAILED')
    expect(driver.mock.calls.at(-1)![0]).toEqual(['rm', '-f', id])
    await expect(box.run(read, signal)).rejects.toThrow('SANDBOX_CLOSED')
  }
})
test.each(['../file', '/abs', 'a//b', '.', 'a/..', 'x\\file', 'bad\x00name', 'x/'.repeat(600)])(
  'reject unsafe paths %j before Docker exec',
  async (path) => {
    const { driver, open } = fixture()
    const box = await open()
    await expect(box.run({ name: 'fs.read', args: { path } }, signal)).rejects.toThrow(
      'INVALID_ACTION',
    )
    expect(driver).toHaveBeenCalledOnce()
  },
)
test.each([
  { name: 'fs.read', args: {} },
  { name: 'fs.read', args: { path: 'a', extra: 'oops' } },
  { name: 'fs.write', args: { path: 'a', content: null } },
  { name: 'sandbox.exec', args: { command: 'x'.repeat(32000) } },
  { name: 'shell', args: {} },
  { name: 'constructor', args: {} },
])('invalid operation %# fails closed', async (action) => {
  const { open } = fixture()
  await expect((await open()).run(action as typeof read, signal)).rejects.toThrow('INVALID_ACTION')
})

test('container inspections use the same fixed scripts and positional operands as local ones', async () => {
  const { runner, open } = fixture()
  const box = await open()
  await box.run({ name: 'sandbox.exec', args: { command: 'ls -la ./src/' } }, signal)
  const argv = runner.mock.calls[0]![0]
  expect(argv.slice(-4)).toEqual([expect.stringContaining('exec ls'), 'friday', 'src', '-la'])
  expect(argv[4]).toContain('"$@"')
  await box.close()
})
