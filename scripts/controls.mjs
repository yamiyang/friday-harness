import {
  mkdtempSync,
  writeFileSync as write,
  rmSync,
  mkdirSync,
  symlinkSync,
  copyFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
const tmp = mkdtempSync('.controls-')
try {
  process.chdir(tmp)
  symlinkSync(resolve('../node_modules'), 'node_modules', 'dir')
  copyFileSync('../vitest.config.ts', 'vitest.config.ts')
  mkdirSync('packages/kernel/src', { recursive: true })
  mkdirSync('tests/unit', { recursive: true })
  const src = 'packages/kernel/src/budget.ts'
  const test = 'tests/unit/budget.test.ts'
  const guard = () => spawnSync(process.execPath, ['../scripts/coverage.mjs'], { encoding: 'utf8' })
  function check(label, match) {
    const r = spawnSync(resolve('node_modules/.bin/vitest'), ['run'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    })
    const out = r.stdout + r.stderr
    if (match) {
      assert.equal(r.status, 1, out)
      assert.match(out, match)
    } else assert.equal(r.status, 0, out)
    console.log(label, 'exit', r.status)
  }
  check('empty', /No test files/)
  write(src, 'export function canStart(a:number,b:number){ if(a>=b) return false\nreturn true }')
  const under =
    "import {test,expect} from 'vitest';import {canStart} from '../../packages/kernel/src/budget';test('under',()=>expect(canStart(1,2)).toBe(true))"
  write(test, under)
  check('branch', /branches .*50%/)
  write(test, under + ";test('equal',()=>expect(canStart(2,2)).toBe(false))")
  const extra = 'packages/kernel/src/extra.ts'
  write(extra, 'export const unused=()=>1')
  check('unimported', /extra.ts/)
  rmSync(extra)
  check('full', null)
  assert.equal(guard().status, 0, guard().stderr)
  write(extra, 'export const unused=()=>1')
  assert.match(guard().stderr, /Missing coverage.*extra.ts/)
  console.log('omitted file rejected')
} finally {
  process.chdir('..')
  rmSync(tmp, { recursive: true, force: true })
}
