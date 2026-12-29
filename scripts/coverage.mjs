import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import ts from 'typescript'
const read = (p) => readFileSync(p, 'utf8')
const report = JSON.parse(read('coverage/coverage-summary.json'))
let count = 0
for (const p of globSync(['packages/*/src/**/*.ts', 'tests/**/*.ts'])) {
  const text = read(p)
  assert.doesNotMatch(
    text,
    /\b(?:istanbul|c8|v8|node:coverage)\s+(?:ignore|disable)|\.(?:skip|skipIf|runIf|only|todo)\b|\b(?:xit|xtest|fit|xdescribe)\s*\(/,
    p,
  )
  if (p.startsWith('tests/')) continue
  const js = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      removeComments: true,
    },
  }).outputText
  if (!js.replace(/export\s*\{\s*\};?/g, '').trim()) continue
  const row = report[resolve(p)]
  assert(row, 'Missing coverage for ' + p)
  assert(row.statements.total > 0, 'No statements measured in ' + p)
  for (const key of ['lines', 'statements', 'functions', 'branches'])
    assert.equal(row[key].covered, row[key].total, p + ' ' + key)
  count++
}
assert(count > 0, 'Empty coverage inventory')
console.log(count, 'executable files verified independently')
