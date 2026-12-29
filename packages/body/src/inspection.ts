export const privateName =
  /^(?:\.|id_(?:rsa|ed25519|ecdsa|dsa)$|authorized_keys$)|\.(?:pem|key|p12|pfx)$|(?:^|[._-])(?:secrets?|credentials?|passwords?|tokens?|service[-_]account)(?:[._-]|$)/i

// Both execution adapters use the same closed grammar as CLI review. The caller
// supplies only positional arguments to fixed scripts, never shell source.
const listing = `
dir=$1
shift
part=$dir
while :; do
  if [ -L "$part" ]; then echo ACCESS_DENIED; exit 1; fi
  case "$part" in */*) part=\${part%/*} ;; *) break ;; esac
done
exec ls "$@" -- "$dir"`

// Even status can run a configured filesystem monitor or content filter.
const status = `
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=''
git --no-pager config --includes --name-only --get-regexp '^filter[.]|^core[.]worktree$' >/dev/null
if [ "$?" != 1 ]; then echo ACCESS_DENIED; exit 1; fi
exec git --no-pager --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null status --ignore-submodules=all "$@"`
const statusFlag =
  /^(?:-[sb]+|-u(?:no|normal|all)?|--(?:short|branch|porcelain(?:=v[12])?|untracked-files(?:=no|=normal|=all)?))$/

export function inspection(command: string): string[] | undefined {
  if (/[^a-zA-Z0-9._=\/ \t-]/.test(command)) return
  const [program, ...args] = command.trim().split(/[ \t]+/)
  if (program === 'pwd' && (!args.length || (args.length === 1 && /^-[LP]$/.test(args[0]!))))
    return ['pwd "$@"', 'friday', ...args]
  if (program === 'git') {
    if (args.length === 1 && args[0] === '--version') return ['exec git --version']
    if (args.shift() === 'status' && args.every((flag) => statusFlag.test(flag)))
      return [status, 'friday', ...args]
  }
  if (program !== 'ls') return
  const last = args.at(-1)
  const dir = last && !last.startsWith('-') ? args.pop()! : '.'
  if (args.at(-1) === '--') args.pop()
  if (!args.every((flag) => /^-[1aAldFhitrSst]+$/.test(flag))) return
  const relative = dir.replace(/^\.\//, '').replace(/\/$/, '') || '.'
  if (
    dir.startsWith('/') ||
    (relative !== '.' &&
      relative.split('/').some((part) => !/^[a-zA-Z0-9_]/.test(part) || privateName.test(part)))
  )
    return
  return [listing, 'friday', relative, ...args]
}
