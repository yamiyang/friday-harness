// Run independent Vitest processes against an isolated working copy.
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import ts from 'typescript'
const file = 'packages/kernel/src/index.ts'
const original = readFileSync(file, 'utf8')
const tree = ts.createSourceFile(file, original, ts.ScriptTarget.Latest, true)
const changes = []
function add(node, replacement) {
  const pos = node.getStart(tree)
  changes.push({
    line: tree.getLineAndCharacterOfPosition(pos).line + 1,
    old: node.getText(),
    replacement,
    pos,
    end: node.end,
  })
}
const operators = new Map([
  ['===', '!=='],
  ['!==', '==='],
  ['>', '>='],
  ['<', '<='],
  ['>=', '>'],
  ['<=', '<'],
  ['&&', '||'],
  ['||', '&&'],
  ['+', '-'],
])
function visit(n) {
  if (ts.isBinaryExpression(n)) {
    const replacement = operators.get(n.operatorToken.getText())
    if (replacement) add(n.operatorToken, replacement)
  }
  if (ts.isIfStatement(n)) add(n.expression, 'false')
  if (ts.isCallExpression(n) && n.expression.getText() === 'requireState')
    add(n.arguments[0], 'true')
  ts.forEachChild(n, visit)
}
visit(tree)
assert(changes.length > 0)
const dir = mkdtempSync('.mutation-')
try {
  for (const f of [
    'tsconfig.base.json',
    'vitest.config.ts',
    'tests/unit',
    'tests/fixtures',
    'packages',
    'package.json',
  ]) {
    cpSync(f, dir + '/' + f, {
      recursive: true,
      filter: (p) => !/(node_modules|dist|tsbuildinfo)/.test(p),
    })
  }
  symlinkSync(resolve('node_modules'), dir + '/node_modules', 'dir')
  function run(...files) {
    const result = spawnSync(
      resolve('node_modules/.bin/vitest'),
      ['run', '--coverage.enabled=false', ...files],
      {
        cwd: dir,
        encoding: 'utf8',
        // A full baseline runs all SDK, CLI and protocol tests on shared CI runners.
        timeout: files.length ? 15_000 : 60_000,
        env: { ...process.env, NO_COLOR: '1' },
      },
    )
    if (result.error) throw result.error
    const output = result.stdout + result.stderr
    if (result.status === 0) return true
    assert(result.status === 1 && /Tests\s+\d+ failed/.test(output), output)
    return false
  }
  assert(run(), 'Baseline failed')
  const survivors = []
  for (const m of changes) {
    writeFileSync(
      dir + '/' + file,
      original.slice(0, m.pos) + m.replacement + original.slice(m.end),
    )
    // Broken approval transitions can wedge an automatic reviewer. Exercise pure
    // transitions first, then require the full suite to kill any remaining mutant.
    if (
      run('tests/unit/actions.test.ts', 'tests/unit/kernel.test.ts', 'tests/unit/budget.test.ts') &&
      run()
    ) {
      survivors.push(m)
      console.log('SURVIVED', m.line, m.old, '->', m.replacement)
    }
  }
  const killed = changes.length - survivors.length
  console.log(
    'Kernel guard and operator mutations:',
    killed,
    '/',
    changes.length,
    'killed',
    ((100 * killed) / changes.length).toFixed(2) + '%',
  )
  if (survivors.length) process.exitCode = 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
