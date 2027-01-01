import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { digest } from '@friday/protocol'
import type { BodyTarget } from './registry.js'

// The owner's saved choice for one Body. Hosts read it to issue a fresh runtime
// grant. The file is never a grant and nothing in it can restore an expired one.
export type LocalPolicy =
  | { relationship: 'none' }
  | { relationship: 'private' | 'shared' }
  | { relationship: 'borrowed'; expiresAt: number }

export const maxLeaseHours = 720
const invalid = () => Error('INVALID_LOCAL_POLICY')
// The owner lends the Body to each Being separately. Without a name the setting
// belongs to Friday Harness. One file each keeps concurrent changes independent.
// Other Bodies are keyed by their destination, so a reused name grants nothing.
function locate(home: string, being?: string, body?: BodyTarget) {
  const dir = join(home, '.friday')
  if (other(body)) {
    const { name, type, target = null, image = null } = body
    return join(dir, 'body-access', digest([being ?? null, name, type, target, image]) + '.json')
  }
  return being === undefined
    ? join(dir, 'local-body.json')
    : join(dir, 'local-body', digest(being) + '.json')
}

const other = (body?: BodyTarget): body is BodyTarget => body !== undefined && body.type !== 'local'
const plain = (value: unknown): value is 'none' | 'private' | 'shared' =>
  value === 'none' || value === 'private' || value === 'shared'

export function createLocalPolicy(
  relationship: unknown,
  hours: unknown,
  now = Date.now(),
): LocalPolicy {
  if (relationship === 'borrowed') {
    if (!Number.isInteger(hours) || Number(hours) < 1 || Number(hours) > maxLeaseHours)
      throw invalid()
    return { relationship, expiresAt: now + Number(hours) * 3600000 }
  }
  if (!plain(relationship) || hours !== undefined) throw invalid()
  return { relationship }
}

export function localPolicyActive(policy: LocalPolicy, now = Date.now()) {
  if (policy.relationship === 'none') return false
  return policy.relationship !== 'borrowed' || now < policy.expiresAt
}

// This computer starts out shared. Every other Body stays closed until it is lent.
export function readLocalPolicy(home: string, being?: string, body?: BodyTarget): LocalPolicy {
  const file = locate(home, being, body)
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return { relationship: other(body) ? 'none' : 'shared' }
  // Another account must not be able to widen this access.
  if (!info.isFile() || info.size > 4096 || info.mode & 0o022) throw invalid()
  let saved
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw invalid()
  }
  const { version, relationship, expiresAt, being: subject, body: name } = Object(saved)
  if (version !== 1 || subject !== being || name !== (other(body) ? body.name : undefined))
    throw invalid()
  if (relationship === 'borrowed' && Number.isSafeInteger(expiresAt))
    return { relationship, expiresAt }
  if (!plain(relationship) || expiresAt !== undefined) throw invalid()
  return { relationship }
}

export function saveLocalPolicy(
  home: string,
  policy: LocalPolicy,
  being?: string,
  body?: BodyTarget,
) {
  const file = locate(home, being, body)
  const name = other(body) ? body.name : undefined
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + crypto.randomUUID()
  try {
    writeFileSync(
      temp,
      JSON.stringify({ version: 1, being, body: name, ...policy }, null, 2) + '\n',
      {
        mode: 0o600,
        flag: 'wx',
      },
    )
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
