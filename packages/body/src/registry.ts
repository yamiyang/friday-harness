import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type BodyTarget = {
  name: string
  type: 'local' | 'docker' | 'ssh' | 'remote'
  target?: string
  image?: string
}
export class BodyError extends Error {}
export const builtinBodies: readonly BodyTarget[] = [
  { name: 'local', type: 'local' },
  { name: 'docker', type: 'docker' },
  { name: 'remote', type: 'remote' },
]
export function sshTarget(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}@)?[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}$/.test(value)
  )
}
export function validateBody(entry: BodyTarget) {
  const { name, type, target, image } = entry
  if (
    typeof name !== 'string' ||
    name === 'mock' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) ||
    builtinBodies.some((b) => b.name === name) ||
    !['ssh', 'docker'].includes(type) ||
    Object.keys(entry).some((k) => !['name', 'type', 'target', 'image'].includes(k)) ||
    (type === 'ssh' ? !sshTarget(target) : target !== undefined) ||
    (image !== undefined && (typeof image !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(image)))
  )
    throw new BodyError('INVALID_BODY')
}
export function parseRegistry(raw?: string): { entries: BodyTarget[]; selected: string } {
  if (raw === undefined) return { entries: [], selected: 'local' }
  try {
    const saved = JSON.parse(raw)
    if (saved.version !== 1 || !Array.isArray(saved.entries)) throw Error()
    const entries: BodyTarget[] = saved.entries
    entries.forEach(validateBody)
    const selected = saved.selected === 'mock' ? 'local' : saved.selected
    if (
      new Set(entries.map((e) => e.name)).size !== entries.length ||
      ![...builtinBodies, ...entries].some((t) => t.name === selected)
    )
      throw Error()
    return { entries, selected }
  } catch {
    throw new BodyError('INVALID_REGISTRY')
  }
}

type Env = Record<string, string | undefined>
// Every Body the owner can lend. The configured worker address is part of its identity.
export function listBodies(raw: string | undefined, env: Env): BodyTarget[] {
  const url = env.FRIDAY_BODY_URL
  return [...builtinBodies, ...parseRegistry(raw).entries].map((item) =>
    item.type === 'remote' && url && URL.canParse(url)
      ? { ...item, target: new URL(url).origin }
      : { ...item },
  )
}
export function readRegistry(home: string) {
  const file = join(home, '.friday', 'bodies.json')
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}
// Adapters start their client from the same fixed directories. This opens no connection.
export function bodyInstalled({ type, target }: BodyTarget) {
  if (type === 'local') return true
  if (type === 'remote') return target !== undefined
  return ['/usr/local/bin', '/usr/bin', '/bin'].some((dir) => existsSync(join(dir, type)))
}
