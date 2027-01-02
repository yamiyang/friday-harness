import { inspection, privateName } from './inspection.js'
import { parsePatch } from './text.js'
import type { Action } from '@friday/protocol'

// A host decision for each exact action. Body validation still runs at dispatch.
const automation = /^(?:bin|scripts|node_modules|vendor|hooks|workflows)$/i
const entryPoints = new Set([
  'agents.md',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.toml',
  'cargo.lock',
  'build.rs',
  'pyproject.toml',
  'setup.py',
  'go.mod',
  'go.sum',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'gemfile',
  'jenkinsfile',
  'gnumakefile',
  'makefile',
])
const config =
  /^(?:dockerfile(?:\..+)?|(?:docker-)?compose\.ya?ml|tsconfig.*\.json|requirements.*\.txt|(?:.*\.)?(?:config|settings)\..+)$/i
const shell = /\.(?:sh|bash|zsh|fish|ps1|bat|cmd)$/i

function unsafe(path: string) {
  const parts = path.split('/')
  return (
    /[\\\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(path) ||
    parts.some((part) => !part || privateName.test(part))
  )
}
function riskyPath(path: string) {
  const parts = path.split('/')
  return parts.some(
    (part) =>
      automation.test(part) ||
      entryPoints.has(part.toLowerCase()) ||
      config.test(part) ||
      shell.test(part),
  )
}

export function needsReview({ name, args }: Action) {
  if (name === 'sandbox.exec' && inspection(args.command!)) return false
  if (name === 'fs.grep' || name === 'fs.glob' || name === 'fs.list') {
    const path = args.path ?? '.'
    return path !== '.' && unsafe(path)
  }
  if (name === 'fs.apply_patch') {
    const parsed = parsePatch(args.patch!)
    return !parsed.ok || unsafe(parsed.patch.path) || riskyPath(parsed.patch.path)
  }
  if (name !== 'fs.read' && name !== 'fs.write' && name !== 'fs.edit') return true
  const path = args.path!
  if (unsafe(path)) return true
  if (name === 'fs.read') return false
  const content = name === 'fs.edit' ? args.new! : args.content!
  const trimmed = content.trim()
  return !trimmed || trimmed.startsWith('#!') || riskyPath(path)
}
