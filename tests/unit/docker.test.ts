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

test('new file, search and cwd commands validate before Docker exec', async () => {
  const invalid = [
    { name: 'fs.read', args: { path: 'a', offset: '0' } },
    { name: 'fs.read', args: { path: 'a', limit: 'x' } },
    { name: 'fs.edit', args: { path: 'a', old: '', new: 'b' } },
    { name: 'fs.edit', args: { path: 'a', old: 'x', new: 'b', replace_all: 'yes' } },
    { name: 'fs.edit', args: { path: '.', old: 'x', new: 'b' } },
    { name: 'fs.apply_patch', args: { patch: '' } },
    { name: 'fs.grep', args: { pattern: '' } },
    { name: 'fs.grep', args: { pattern: 'x', regex: 'maybe' } },
    { name: 'fs.grep', args: { pattern: 'x', glob: '../x' } },
    { name: 'fs.grep', args: { pattern: 'x', context: '-1' } },
    { name: 'fs.grep', args: { pattern: 'x', maxResults: '0' } },
    { name: 'fs.grep', args: { pattern: '[', regex: 'true' } },
    { name: 'fs.grep', args: { pattern: 'x', path: '../x' } },
    { name: 'fs.glob', args: { pattern: '' } },
    { name: 'fs.glob', args: { pattern: '../x' } },
    { name: 'fs.glob', args: { pattern: '*.ts', maxResults: '0' } },
    { name: 'fs.glob', args: { pattern: '*.ts', path: '../x' } },
    { name: 'fs.list', args: { path: '../x' } },
    { name: 'sandbox.exec', args: { command: 'pwd', cwd: '../x' } },
  ]
  for (const action of invalid) {
    const { runner, open } = fixture()
    const box = await open()
    await expect(box.run(action as typeof read, signal)).rejects.toThrow('INVALID_ACTION')
    expect(runner).not.toHaveBeenCalled()
  }
})

test('new file, search and cwd commands pass positional operands to fixed scripts', async () => {
  const { runner, open } = fixture()
  const box = await open()
  await box.run({ name: 'fs.read', args: { path: 'a', offset: '2' } }, signal)
  await box.run({ name: 'fs.read', args: { path: 'a', limit: '3' } }, signal)
  await box.run(
    { name: 'fs.grep', args: { pattern: 'x' } },
    signal,
  )
  await box.run(
    {
      name: 'fs.grep',
      args: {
        pattern: 'x',
        path: '.',
        glob: '*.ts',
        regex: 'true',
        context: '2',
        maxResults: '5',
      },
    },
    signal,
  )
  await box.run({ name: 'fs.glob', args: { pattern: '*.ts' } }, signal)
  await box.run(
    { name: 'fs.glob', args: { pattern: '*.ts', path: '.', maxResults: '5' } },
    signal,
  )
  await box.run({ name: 'fs.list', args: {} }, signal)
  await box.run({ name: 'fs.list', args: { path: '.' } }, signal)
  await box.run({ name: 'sandbox.exec', args: { command: 'pwd', cwd: 'src' } }, signal)
  const commands = runner.mock.calls.map(([argv]) => argv)
  expect(commands[0]!.slice(-3)).toEqual(['a', '2', ''])
  expect(commands[1]!.slice(-3)).toEqual(['a', '', '3'])
  expect(commands[2]!.slice(-7)).toEqual(['.', 'x', '', 'false', '0', '100', 'false'])
  expect(commands[3]!.slice(-7)).toEqual([
    '.',
    'x',
    '^[^/]*\\.ts$',
    'true',
    '2',
    '5',
    'false',
  ])
  expect(commands[4]!.slice(-4)).toEqual(['.', '*.ts', '200', '^[^/]*\\.ts$'])
  expect(commands[5]!.slice(-4)).toEqual(['.', '*.ts', '5', '^[^/]*\\.ts$'])
  expect(commands[6]!.at(-1)).toBe('.')
  expect(commands[7]!.at(-1)).toBe('.')
  expect(commands[8]).toEqual(expect.arrayContaining(['src', 'friday', 'pwd "$@"']))
  expect(commands[8]![4]).toContain('cd "$p"')
  await box.close()
})

test('docker edit and patch run in Node and fail closed before writing', async () => {
  const edit = { name: 'fs.edit', args: { path: 'a.txt', old: 'one', new: '1' } }
  const patch = {
    name: 'fs.apply_patch',
    args: {
      patch: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+ONE\n',
    },
  }
  {
    const { runner, open } = fixture()
    const box = await open()
    runner.mockResolvedValueOnce({ output: 'OK:one two\n', code: 0 })
    runner.mockResolvedValueOnce({ output: 'written', code: 0 })
    expect(await box.run(edit, signal)).toBe('edited')
    expect(runner).toHaveBeenCalledTimes(2)
    expect(runner.mock.calls[1]![0].at(-1)).toBe('1 two\n')
    runner.mockResolvedValueOnce({ output: 'OK:one\n', code: 0 })
    runner.mockResolvedValueOnce({ output: 'written', code: 0 })
    expect(await box.run(patch, signal)).toBe('patched')
  }
  for (const [output, expected] of [
    ['INVALID_PATH', 'INVALID_PATH'],
    ['ERR:NOT_FOUND', 'NOT_FOUND'],
    ['ERR:ACCESS_DENIED', 'ACCESS_DENIED'],
    ['weird', 'ACCESS_DENIED'],
    ['OK:a\0b', 'ACCESS_DENIED'],
  ] as const) {
    const { runner, open } = fixture()
    const box = await open()
    runner.mockResolvedValueOnce({ output, code: 0 })
    expect(await box.run(edit, signal)).toBe(expected)
    expect(runner).toHaveBeenCalledTimes(1)
  }
  {
    const { runner, open } = fixture()
    const box = await open()
    runner.mockResolvedValueOnce({ output: 'OK:no match\n', code: 0 })
    expect(await box.run(edit, signal)).toBe('NO_MATCH')
    runner.mockResolvedValueOnce({ output: 'OK:x' + 'a'.repeat(24575), code: 0 })
    expect(
      await box.run({ name: 'fs.edit', args: { path: 'a.txt', old: 'x', new: 'yy' } }, signal),
    ).toBe('WRITE_FAILED')
    runner.mockResolvedValueOnce({ output: 'OK:one two\n', code: 0 })
    runner.mockResolvedValueOnce({ output: 'WRITE_FAILED', code: 0 })
    expect(await box.run(edit, signal)).toBe('WRITE_FAILED')
    runner.mockResolvedValueOnce({ output: 'OK:one\n', code: 0 })
    expect(
      await box.run(
        {
          name: 'fs.apply_patch',
          args: { patch: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-two\n+TWO\n' },
        },
        signal,
      ),
    ).toBe('PATCH_FAILED')
  }
  {
    const { runner, open } = fixture()
    const box = await open()
    expect(
      await box.run({ name: 'fs.apply_patch', args: { patch: 'not a patch' } }, signal),
    ).toBe('INVALID_PATCH')
    expect(runner).not.toHaveBeenCalled()
  }
})
