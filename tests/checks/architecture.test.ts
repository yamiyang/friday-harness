import { test, expect } from 'vitest'
import { globSync, readFileSync } from 'node:fs'
import ts from 'typescript'
const policy: Record<string, string[]> = {
  'provider-compatible': ['protocol', './http.js', './images.js', './responses.js', './signin.js'],
  body: [
    'protocol',
    './policy.js',
    './registry.js',
    './docker.js',
    './permissions.js',
    './inspection.js',
    './local.js',
    './stdio.js',
    './ssh.js',
    './worker.js',
    './host.js',
    './shell.js',
    './text.js',
    'node:crypto',
    'node:timers/promises',
  ],
  cli: [
    './registry.js',
    './display.js',
    './commands.js',
    './syntax.js',
    '../package.json',
    'body',
    'agent',
    'protocol',
    'node:util',
  ],
  agent: [
    './access.js',
    './budget.js',
    './queue.js',
    './transfer.js',
    './deadline.js',
    './extensions.js',
    './context.js',
    './compaction.js',
    './notice.js',
    './tools.js',
    'body',
    'protocol',
    'harness',
    'runtime',
    'memory',
    'provider-compatible',
  ],
  a2a: [
    './client.js',
    './errors.js',
    './feed.js',
    './http.js',
    './model.js',
    './rpc.js',
    './schema.js',
    './sse.js',
    './tasks.js',
  ],
  protocol: ['node:crypto'],
  kernel: ['protocol'],
  harness: ['protocol', 'kernel'],
  runtime: ['kernel', 'protocol', 'harness'],
  memory: ['protocol', 'runtime'],
  testkit: ['node:util', 'runtime', 'memory', 'protocol', 'harness', 'kernel'],
}
const hosts: Record<string, string[]> = {
  'packages/provider-compatible/src/signin.ts': ['node:crypto', './http.js'],
  'packages/cli/src/index.ts': [
    'body',
    './commands.js',
    'node:process',
    'node:os',
    'node:path',
    'node:fs',
    'node:readline',
  ],
  'packages/body/src/output.ts': ['node:fs', 'node:os', 'node:path'],
  'packages/body/src/shell.ts': [
    'node:child_process',
    'node:os',
    'node:process',
    './inspection.js',
    './output.js',
  ],
  'packages/body/src/local.ts': [
    './docker.js',
    './output.js',
    './shell.js',
    './text.js',
    'protocol',
    './worker.js',
    'node:fs',
    'node:path',
  ],
  'packages/body/src/policy.ts': ['protocol', './registry.js', 'node:fs', 'node:path'],
  'packages/body/src/registry.ts': ['node:fs', 'node:path'],
  'packages/body/src/ssh.ts': [
    './worker.js',
    './stdio.js',
    'node:child_process',
    'node:crypto',
    'node:fs',
  ],
  'packages/body/src/host.ts': [
    './worker.js',
    './docker.js',
    './shell.js',
    'node:http',
    'node:child_process',
  ],
}
test('workspace graph and offline imports are closed', () => {
  for (const file of globSync(['packages/*/src/**/*.ts', 'tests/**/*.ts'])) {
    const source = readFileSync(file, 'utf8')
    const group = file.split('/')[1]!
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
    const production = file.startsWith('packages/')
    const terminal = file === 'packages/cli/src/index.ts'
    const shell = file === 'packages/body/src/shell.ts'
    const allowed = production
      ? (hosts[file] ?? policy[group]!)
      : [
          'node:fs',
          'node:events',
          'vitest',
          'fast-check',
          'typescript',
          ...Object.keys(policy),
          ...(file === 'tests/unit/signin.test.ts' ? ['node:crypto'] : []),
        ]
    const dependencies = ts.preProcessFile(source).importedFiles.map((m) => m.fileName)
    for (const spec of dependencies) {
      const name = spec.replace(/^@friday\//, '')
      expect(allowed, file).toContain(name)
    }
    if (production) {
      expect(source).not.toMatch(/\b(?:WebSocket|require|XMLHttpRequest|eval)\b|import\s*\(/)
      if (shell) expect(source).toContain("import { kill } from 'node:process'")
      if (!terminal)
        expect(
          shell ? source.replace("import { kill } from 'node:process'", '') : source,
        ).not.toMatch(/\bprocess\b/)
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
