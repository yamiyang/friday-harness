import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The owner's saved choice for LocalBody. Hosts read it to issue a fresh runtime
// grant. The file is never a grant and nothing in it can restore an expired one.
export type LocalPolicy =
  | { relationship: 'private' | 'shared' }
  | { relationship: 'borrowed'; expiresAt: number }

export const maxLeaseHours = 720
const invalid = () => Error('INVALID_LOCAL_POLICY')
function locate(home: string) {
  const dir = join(home, '.friday')
  return { dir, file: join(dir, 'local-body.json') }
}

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
  if ((relationship !== 'private' && relationship !== 'shared') || hours !== undefined)
    throw invalid()
  return { relationship }
}

export function localPolicyActive(policy: LocalPolicy, now = Date.now()) {
  return policy.relationship !== 'borrowed' || now < policy.expiresAt
}

export function readLocalPolicy(home: string): LocalPolicy {
  const { file } = locate(home)
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return { relationship: 'shared' }
  // Another account must not be able to widen this access.
  if (!info.isFile() || info.size > 4096 || info.mode & 0o022) throw invalid()
  let saved
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw invalid()
  }
  const { version, relationship, expiresAt } = Object(saved)
  if (version !== 1) throw invalid()
  if (relationship === 'borrowed' && Number.isSafeInteger(expiresAt))
    return { relationship, expiresAt }
  if ((relationship !== 'private' && relationship !== 'shared') || expiresAt !== undefined)
    throw invalid()
  return { relationship }
}

export function saveLocalPolicy(home: string, policy: LocalPolicy) {
  const { dir, file } = locate(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = file + '.' + crypto.randomUUID()
  try {
    writeFileSync(temp, JSON.stringify({ version: 1, ...policy }, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}
