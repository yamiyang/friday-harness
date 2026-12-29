import { test, expect, vi } from 'vitest'
import { startDocker } from '@friday/body'

const image = 'sha256:' + '1'.repeat(64)
const id = 'a'.repeat(64)
const read = { name: 'fs.read', args: { path: 'src/a b' } }
const signal = new AbortController().signal
function fixture() {
  const driver = vi
    .fn(async (_args: string[], _signal?: AbortSignal) => 'output')
    .mockResolvedValueOnce(id + '\n')
  return { driver, open: () => startDocker(image, driver) }
}
test('only an immutable local Docker image may be launched', async () => {
  for (const ref of ['--privileged', 'latest', image + '\n', 'sha256:abc']) {
    const { driver } = fixture()
    await expect(async () => startDocker(ref, driver)).rejects.toThrow('INVALID_IMAGE')
    expect(driver).not.toHaveBeenCalled()
  }
})
test('one disposable, bounded non-root workspace persists across operations', async () => {
  const { driver, open } = fixture()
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
  const commands = driver.mock.calls.slice(1).map(([argv]) => argv)
  for (const cmd of commands) expect(cmd.slice(0, 4)).toEqual(['exec', id, '/bin/sh', '-c'])
  expect(commands[0]!.at(-1)).toBe('src/a b')
  expect(commands[1]!.slice(-2)).toEqual(['-v', content])
  expect(commands[1]![4]).not.toContain(content)
  expect(commands[2]!.at(-1)).toBe('echo ok')
  await box.close()
  await box.close()
  expect(driver.mock.calls[4]![0]).toEqual(['rm', '-f', id])
  await expect(box.run(read, signal)).rejects.toThrow('SANDBOX_CLOSED')
  expect(driver).toHaveBeenCalledTimes(5)
})
test('reject unrecognized engine responses before exec', async () => {
  const driver = vi.fn(async () => '--help')
  await expect(startDocker(image, driver)).rejects.toThrow('DOCKER_START')
})
test('execution errors destroy the sandbox and never expose engine diagnostics', async () => {
  const { driver, open } = fixture()
  const box = await open()
  driver.mockRejectedValueOnce(Error('private')).mockRejectedValueOnce(Error('not running'))
  await expect(box.run(read, signal)).rejects.toThrow('SANDBOX_FAILED')
  expect(driver.mock.calls[2]![0]).toEqual(['rm', '-f', id])
  await expect(box.run(read, signal)).rejects.toThrow('SANDBOX_CLOSED')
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
  const { driver, open } = fixture()
  const box = await open()
  await box.run({ name: 'sandbox.exec', args: { command: 'ls -la ./src/' } }, signal)
  const argv = driver.mock.calls[1]![0]
  expect(argv.slice(-4)).toEqual([expect.stringContaining('exec ls'), 'friday', 'src', '-la'])
  expect(argv[4]).toContain('"$@"')
  await box.close()
})
