import { test, expect } from 'vitest'
import { globSync, readFileSync } from 'node:fs'
import ts from 'typescript'
const policy: Record<string, string[]> = {
  'provider-compatible': ['protocol'],
  body: [
    'protocol',
    './docker.js',
    './stdio.js',
    './ssh.js',
    './worker.js',
    './host.js',
    'node:crypto',
    'node:timers/promises',
  ],
  cli: [
    './registry.js',
    './commands.js',
    './syntax.js',
    '../package.json',
    'body',
    'agent',
    'protocol',
    'node:util',
  ],
  agent: ['protocol', 'harness', 'runtime', 'memory', 'provider-compatible'],
  protocol: ['node:crypto'],
  kernel: ['protocol'],
  harness: ['protocol', 'kernel'],
  runtime: ['kernel', 'protocol', 'harness'],
  memory: ['protocol', 'runtime'],
  testkit: ['node:util', 'runtime', 'memory', 'protocol', 'harness', 'kernel'],
}
test('workspace graph and offline imports are closed', () => {
  for (const file of globSync(['packages/*/src/**/*.ts', 'tests/**/*.ts'])) {
    const source = readFileSync(file, 'utf8')
    const group = file.split('/')[1]!
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
    const production = file.startsWith('packages/')
    const terminal = file === 'packages/cli/src/index.ts'
    const allowed = terminal
      ? [
          'body',
          './commands.js',
          'node:process',
          'node:os',
          'node:path',
          'node:fs',
          'node:readline',
        ]
      : file === 'packages/body/src/ssh.ts'
        ? ['./worker.js', './stdio.js', 'node:child_process', 'node:crypto', 'node:fs']
        : file === 'packages/body/src/host.ts'
          ? ['./worker.js', './docker.js', 'node:http', 'node:child_process']
          : production
            ? policy[group]!
            : ['node:fs', 'vitest', 'fast-check', 'typescript', ...Object.keys(policy)]
    const dependencies = ts.preProcessFile(source).importedFiles.map((m) => m.fileName)
    for (const spec of dependencies) {
      const name = spec.replace(/^@friday\//, '')
      expect(allowed, file).toContain(name)
    }
    if (production) {
      expect(source).not.toMatch(/\b(?:WebSocket|require|XMLHttpRequest|eval)\b|import\s*\(/)
      if (!terminal) expect(source).not.toMatch(/\bprocess\b/)
      if (group !== 'provider-compatible' && file !== 'packages/body/src/index.ts')
        expect(source).not.toMatch(/\bfetch\b/)
      if (group === 'kernel') expect(source).not.toMatch(/\bDate\b|Math\.random/)
      for (const stmt of ast.statements)
        if (
          ts.isImportDeclaration(stmt) &&
          group === 'memory' &&
          stmt.moduleSpecifier.getText(ast).includes('@friday/runtime')
        )
          expect(stmt.importClause?.isTypeOnly).toBe(true)
    }
  }
})
