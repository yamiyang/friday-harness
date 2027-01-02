import { inspection } from './inspection.js'
import { explain, type launch } from './shell.js'
import {
  MAX_FILE,
  applyPatch,
  editText,
  globRegExp,
  globValid,
  parsePatch,
  relativePath,
  type ParsedPatch,
} from './text.js'
import type { Action, BodyEvent } from '@friday/protocol'
export interface Sandbox {
  run(action: Action, signal: AbortSignal): Promise<string>
  close(): Promise<void>
}
type Driver = (args: string[]) => Promise<string>
type Runner = (args: string[], signal: AbortSignal) => ReturnType<typeof launch>

type Schema = { fields: string[]; optional: string[] }
const schemas: Record<string, Schema> = {
  'fs.read': { fields: ['path', 'offset', 'limit'], optional: ['offset', 'limit'] },
  'fs.write': { fields: ['path', 'content'], optional: [] },
  'fs.edit': { fields: ['path', 'old', 'new', 'replace_all'], optional: ['replace_all'] },
  'fs.apply_patch': { fields: ['patch'], optional: [] },
  'fs.grep': {
    fields: ['pattern', 'path', 'glob', 'regex', 'context', 'maxResults'],
    optional: ['path', 'glob', 'regex', 'context', 'maxResults'],
  },
  'fs.glob': { fields: ['pattern', 'path', 'maxResults'], optional: ['path', 'maxResults'] },
  'fs.list': { fields: ['path'], optional: ['path'] },
  'sandbox.exec': { fields: ['command', 'cwd'], optional: ['cwd'] },
}
const positive = /^[1-9][0-9]{0,7}$/
const nonnegative = /^(?:0|[1-9][0-9]{0,2})$/
const flag = (value: string | undefined) => value === undefined || value === 'true' || value === 'false'

// Values travel as positional parameters, never as shell source for file operations.
const guard = `
p="./$1"
[ "$1" = "." ] && p="."
part=$p
while [ "$part" != "." ]; do
  if [ -L "$part" ]; then printf 'INVALID_PATH'; exit 0; fi
  part=$(dirname "$part")
done
`
const read = guard + `
if [ -f "$p" ]; then
  if [ "$#" -gt 1 ]; then
    off=\${2:-1}
    lim=\${3:-200}
    awk -v off="$off" -v lim="$lim" 'NR>=off && NR<off+lim { printf "%d| %s\\n", NR, $0 } { total=NR } END { if (total==0) print "[no lines]"; else if (off>total) printf "[offset %d is beyond end of file (%d lines)]\\n", off, total; else if (off+lim-1 < total) printf "[lines %d-%d of %d; use offset=%d to continue]\\n", off, off+lim-1, total, off+lim }' "$p"
  else
    size=$(wc -c < "$p")
    if [ "$size" -gt 24576 ]; then head -c 24576 "$p"; printf '\\n[truncated; use offset and limit to read more]'; else cat "$p"; fi
  fi
else printf NOT_FOUND; fi`
const write =
  guard +
  'if mkdir -p "$(dirname "$p")" && printf %s "$2" > "$p"; then printf written; else printf WRITE_FAILED; fi'
const grep = guard + `
pattern=$2
filter=$3
mode=-F
[ "$4" = "true" ] && mode=-E
ctx=$5
max=$6
bypath=$7
base=$1
[ "$base" = "." ] && base=""
tmp=/tmp/friday-grep.$$
trap 'rm -f "$tmp" "$tmp.files"' EXIT
if [ -f "$p" ]; then printf '%s\\n' "$p" > "$tmp.files"
elif [ -d "$p" ]; then find "$p" -type d \\( -name .git -o -name node_modules \\) -prune -o -type f -print > "$tmp.files"
else printf NOT_FOUND; exit 0; fi
while IFS= read -r f; do
  rel=\${f#./}
  case "$rel" in
    .*|*/.*|*/id_rsa|*/id_ed25519|*/id_ecdsa|*/id_dsa|*.pem|*.key|*.p12|*.pfx) continue;;
  esac
  if [ -n "$filter" ]; then
    relative=$rel
    if [ -n "$base" ]; then relative=\${rel#"$base"/}; fi
    if [ "$bypath" = "true" ]; then candidate=$relative; else candidate=\${relative##*/}; fi
    printf '%s\\n' "$candidate" | grep -Eq -- "$filter" || continue
  fi
  grep -n $mode -C "$ctx" -- "$pattern" "$f" 2>/dev/null | while IFS= read -r line; do
    printf '%s:%s\\n' "$rel" "$line"
  done >> "$tmp"
done < "$tmp.files"
if [ "$(head -n 1 "$tmp.files")" = "NOT_FOUND" ]; then printf NOT_FOUND
else
  count=$(wc -l < "$tmp")
  if [ "$count" -eq 0 ]; then printf NO_MATCH
  elif [ "$count" -gt "$max" ]; then head -n "$max" "$tmp"; printf '\\n[results truncated at %s; refine the search]' "$max"
  else cat "$tmp"; fi
fi`
const glob = guard + `
base=$1
pattern=$2
max=$3
filter=$4
[ "$base" = "." ] && base=""
if [ ! -d "$p" ]; then if [ -e "$p" ]; then printf NOT_A_DIRECTORY; else printf NOT_FOUND; fi; exit 0; fi
tmp=/tmp/friday-glob.$$
trap 'rm -f "$tmp"' EXIT
find "$p" -type d \\( -name .git -o -name node_modules \\) -prune -o -type f -print | while IFS= read -r f; do
  rel=\${f#./}
  case "$rel" in
    .*|*/.*|*/id_rsa|*/id_ed25519|*/id_ecdsa|*/id_dsa|*.pem|*.key|*.p12|*.pfx) continue;;
  esac
  if [ -n "$base" ]; then sub=\${rel#"$base"/}; else sub=$rel; fi
  printf '%s\\n' "$sub" | grep -Eq -- "$filter" && printf '%s\\n' "$rel"
done | sort > "$tmp"
count=$(wc -l < "$tmp")
if [ "$count" -eq 0 ]; then printf NO_MATCH
elif [ "$count" -gt "$max" ]; then head -n "$max" "$tmp"; printf '\\n[results truncated at %s; refine the pattern]' "$max"
else cat "$tmp"; fi`
const list = guard + `
base=$1
[ "$base" = "." ] && base=""
if [ ! -d "$p" ]; then if [ -e "$p" ]; then printf NOT_A_DIRECTORY; else printf NOT_FOUND; fi; exit 0; fi
tmp=/tmp/friday-list.$$
trap 'rm -f "$tmp" "$tmp.sorted"' EXIT
: > "$tmp"
for f in "$p"/*; do
  [ -e "$f" ] || continue
  name=\${f##*/}
  case "$name" in node_modules|.*|id_rsa|id_ed25519|id_ecdsa|id_dsa|*.pem|*.key|*.p12|*.pfx) continue;; esac
  [ -L "$f" ] && continue
  entry=$name
  if [ -n "$base" ]; then entry="$base/$name"; fi
  if [ -d "$f" ]; then printf '%s/\\n' "$entry" >> "$tmp"; else printf '%s\\n' "$entry" >> "$tmp"; fi
done
sort "$tmp" > "$tmp.sorted"
if [ ! -s "$tmp.sorted" ]; then printf NO_ENTRIES; else cat "$tmp.sorted"; fi`
const shell = '/bin/sh -c "$@" 2>&1; printf "\\nexit=%s" "$?"'
const execCwd = guard + `
if [ ! -d "$p" ]; then printf 'ACCESS_DENIED'; exit 0; fi
cd "$p" || { printf 'ACCESS_DENIED'; exit 0; }
shift
/bin/sh -c "$@" 2>&1
printf "\\nexit=%s" "$?"`
const internalRead =
  guard +
  'if [ -f "$p" ]; then if [ "$(wc -c < "$p")" -gt 24576 ]; then printf "ERR:ACCESS_DENIED"; else printf "OK:"; cat "$p"; fi; elif [ -e "$p" ]; then printf "ERR:ACCESS_DENIED"; else printf "ERR:NOT_FOUND"; fi'
const internalWrite =
  guard +
  'if [ ! -d "$(dirname "$p")" ]; then printf NOT_FOUND; exit 0; fi; t="$p.friday.$$"; if printf %s "$2" > "$t" && mv -f "$t" "$p"; then printf written; else rm -f "$t"; printf WRITE_FAILED; fi'

function validate(name: string, args: Record<string, string>) {
  if (!Object.hasOwn(schemas, name)) throw Error('INVALID_ACTION')
  const schema = schemas[name]!
  if (
    Object.keys(args).some((key) => !schema.fields.includes(key)) ||
    schema.fields.some((key) => !schema.optional.includes(key) && !Object.hasOwn(args, key))
  )
    throw Error('INVALID_ACTION')
  for (const key of Object.keys(args)) {
    const value = args[key]
    if (typeof value !== 'string' || value.includes('\0') || Buffer.byteLength(value) > 24576)
      throw Error('INVALID_ACTION')
  }
  const path = args.path
  if (path !== undefined && !relativePath(path, name !== 'fs.read' && name !== 'fs.write' && name !== 'fs.edit'))
    throw Error('INVALID_ACTION')
  if (name === 'fs.read') {
    if (args.offset !== undefined && !positive.test(args.offset)) throw Error('INVALID_ACTION')
    if (args.limit !== undefined && !positive.test(args.limit)) throw Error('INVALID_ACTION')
  }
  if (name === 'fs.edit') {
    if (!args.old || !flag(args.replace_all)) throw Error('INVALID_ACTION')
  }
  if (name === 'fs.apply_patch' && !args.patch) throw Error('INVALID_ACTION')
  if (name === 'fs.grep') {
    if (!args.pattern || !flag(args.regex)) throw Error('INVALID_ACTION')
    if (args.glob !== undefined && !globValid(args.glob)) throw Error('INVALID_ACTION')
    if (args.context !== undefined && !nonnegative.test(args.context)) throw Error('INVALID_ACTION')
    if (args.maxResults !== undefined && !positive.test(args.maxResults)) throw Error('INVALID_ACTION')
    if (args.regex === 'true') {
      try {
        new RegExp(args.pattern)
      } catch {
        throw Error('INVALID_ACTION')
      }
    }
  }
  if (name === 'fs.glob') {
    if (!args.pattern || !globValid(args.pattern)) throw Error('INVALID_ACTION')
    if (args.maxResults !== undefined && !positive.test(args.maxResults)) throw Error('INVALID_ACTION')
  }
  if (name === 'sandbox.exec' && args.cwd !== undefined && !relativePath(args.cwd, true))
    throw Error('INVALID_ACTION')
}

export function command({ name, args }: Action): string[] {
  validate(name, args)
  if (name === 'sandbox.exec') {
    const run = inspection(args.command!) ?? [args.command!]
    if (args.cwd === undefined) return [shell, 'friday', ...run]
    return [execCwd, 'friday', args.cwd, ...run]
  }
  if (name === 'fs.write') return [write, 'friday', args.path!, args.content!]
  if (name === 'fs.read') {
    if (args.offset === undefined && args.limit === undefined)
      return [read, 'friday', args.path!]
    return [read, 'friday', args.path!, args.offset ?? '', args.limit ?? '']
  }
  if (name === 'fs.edit') return [shell, 'friday', args.path!]
  if (name === 'fs.apply_patch') return [shell, 'friday', args.patch!]
  if (name === 'fs.grep')
    return [
      grep,
      'friday',
      args.path ?? '.',
      args.pattern!,
      args.glob === undefined ? '' : globRegExp(args.glob).source,
      args.regex ?? 'false',
      args.context ?? '0',
      args.maxResults ?? '100',
      args.glob?.includes('/') === true ? 'true' : 'false',
    ]
  if (name === 'fs.glob')
    return [
      glob,
      'friday',
      args.path ?? '.',
      args.pattern!,
      args.maxResults ?? '200',
      globRegExp(args.pattern!).source,
    ]
  return [list, 'friday', args.path ?? '.']
}

export function valid(action: Action) {
  try {
    command(action)
    return true
  } catch {
    return false
  }
}
/** Nothing ran, so the model can simply correct the call. */
export const unusable = (executionId: string): BodyEvent => ({
  type: 'failed',
  executionId,
  retryable: false,
  outcome: 'not_applied',
  code: 'INVALID_ARGUMENTS',
})

export async function startDocker(image: string, driver: Driver, runner: Runner): Promise<Sandbox> {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('INVALID_IMAGE')
  const id = (
    await driver([
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--user=65534:65534',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--pids-limit=64',
      '--memory=256m',
      '--memory-swap=256m',
      '--cpus=1',
      '--log-driver=none',
      '--tmpfs=/workspace:rw,nosuid,nodev,noexec,size=64m,uid=65534,gid=65534,mode=0700',
      '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777',
      '--workdir=/workspace',
      '--entrypoint=/bin/sleep',
      image,
      '3600',
    ])
  ).trim()
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('DOCKER_START')
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await driver(['rm', '-f', id])
  }
  return {
    close,
    async run(action, signal) {
      if (closed) throw Error('SANDBOX_CLOSED')
      const argv = command(action)
      // Killing the local CLI alone does not stop what runs in the container. Signal
      // everything there except its init, so the files survive for the next call.
      async function reap() {
        try {
          await driver(['exec', id, '/bin/sh', '-c', 'kill -9 -1'])
        } catch {
          // The container no longer answers. Never leave a command running in it.
          await close().catch(() => {})
        }
      }
      async function raw(args: string[]) {
        let result: Awaited<ReturnType<Runner>>
        try {
          result = await runner(['exec', id, '/bin/sh', '-c', ...args], signal)
          if (!result.stopped && result.code !== 0) throw Error()
        } catch {
          await reap()
          throw Error('SANDBOX_FAILED')
        }
        if (!result.stopped) return result.output
        await reap()
        return result.output + explain(result.stopped) + '\nexit=' + result.code
      }
      if (action.name === 'fs.edit' || action.name === 'fs.apply_patch') {
        let parsed: ParsedPatch | undefined
        let path: string
        if (action.name === 'fs.edit') path = action.args.path!
        else {
          const result = parsePatch(action.args.patch!)
          if (!result.ok) return 'INVALID_PATCH'
          parsed = result.patch
          path = parsed.path
        }
        const readBack = await raw([internalRead, 'friday', path])
        if (readBack === 'INVALID_PATH') return 'INVALID_PATH'
        if (readBack.startsWith('ERR:')) return readBack.slice(4)
        if (!readBack.startsWith('OK:')) return 'ACCESS_DENIED'
        const content = readBack.slice(3)
        if (content.includes('\0')) return 'ACCESS_DENIED'
        let next: string
        if (parsed) {
          const applied = applyPatch(content, parsed)
          if (!applied.ok) return 'PATCH_FAILED'
          next = applied.content
        } else {
          const edited = editText(
            content,
            action.args.old!,
            action.args.new!,
            action.args.replace_all === 'true',
          )
          if (!edited.ok) return edited.code
          next = edited.content
        }
        if (Buffer.byteLength(next) > MAX_FILE) return 'WRITE_FAILED'
        const written = await raw([internalWrite, 'friday', path, next])
        if (written !== 'written') return written
        return action.name === 'fs.edit' ? 'edited' : 'patched'
      }
      return raw(argv)
    },
  }
}
