import type { Action } from '@friday/protocol'

// A host decision for each exact action. Body validation still runs at dispatch.
const privateName =
  /^(?:\.|id_(?:rsa|ed25519|ecdsa|dsa)$|authorized_keys$)|\.(?:pem|key|p12|pfx)$|(?:^|[._-])(?:secrets?|credentials?|passwords?|tokens?|service[-_]account)(?:[._-]|$)/i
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

export function needsReview({ name, args }: Action) {
  if (name !== 'fs.read' && name !== 'fs.write') return true
  const path = args.path!
  const parts = path.split('/')
  if (
    /[\\\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(path) ||
    parts.some((part) => !part || privateName.test(part))
  )
    return true
  if (name === 'fs.read') return false
  const content = args.content!.trim()
  return (
    !content ||
    content.startsWith('#!') ||
    parts.some(
      (part) =>
        automation.test(part) ||
        entryPoints.has(part.toLowerCase()) ||
        config.test(part) ||
        shell.test(part),
    )
  )
}
