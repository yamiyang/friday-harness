# LocalBody

[Handbook](README.md) / [CLI reference](commands.md) / [Design decision](decisions/007-local.md)

LocalBody works directly in the directory where you start Friday on macOS or Linux. It needs Node.js 22.18+ and a configured model. Use it only in a trusted personal project. File reads can reach your provider without a separate confirmation. Run from a narrow project directory that contains no sensitive data.

## First session

After [configuring the model](cli.md#first-session), enter a trusted project directory and check the current selection.

```sh
friday body show
friday chat
```

A fresh profile selects `local`. A saved destination takes precedence. Use `friday chat --local` for one session or `friday body use local` to change the saved default. Both CLI aliases share this setting.

Try asking Friday to create a new `hello.txt` with the text `Hello, world!`. This ordinary write runs automatically. Read the file back, exit with `/exit` and inspect it from your terminal. Changes survive exit. Friday does not undo an earlier write when a later step fails.

## Choose how much access to lend

You own this computer. Lend it to Friday Harness and to each Being separately. Everyone starts out shared.

```sh
friday body mode
friday body mode private
friday body mode borrowed --hours 8
friday body mode shared
friday body mode private --being River
friday body mode --being River
friday body mode shared --being River --body build
friday body mode none --being River --body build
```

| Mode | Confirmation | Ends |
| --- | --- | --- |
| `none` | No access | When you choose another mode |
| `private` | None. Every file change and host command runs automatically. | When you choose another mode |
| `shared` | Sensitive actions | When you choose another mode |
| `borrowed` | Every action, including reads | After the lease, from 1 to 720 hours |

Without `--being` the command sets the mode for Friday Harness, which is the `friday` command itself. With `--being` it sets the mode for the Being with that exact name in `friday-being` and the personal edition of Friday Chat. No Being inherits another setting, including the one for Friday Harness. The command does not check that the name exists.

A Being can hold several Bodies at once. Add `--body NAME` to lend any entry from `friday body list`. Every Body except LocalBody starts at `none`. The choice belongs to the exact destination, so pointing the same name at another host closes access again. Friday Harness itself selects one target per run, so `--body` needs `--being` for anything but `local`.

Modes survive restarts. Friday Harness uses `~/.friday/local-body.json`. Each Being has its own file in `~/.friday/local-body/`, named by a digest of its name. Choices for other Bodies live in `~/.friday/body-access/`. Each host issues a new runtime grant from the saved mode. A running `friday` session keeps the grant it started with.

An ended lease never turns back into shared access. `friday run` and `friday chat` stop with `BODY_LEASE_EXPIRED` until you renew it or choose another mode. An invalid file, a symbolic link or a file that other accounts can write stops the session with `INVALID_LOCAL_POLICY`. Saving a mode replaces the file. `--trust` skips confirmations for one invocation and cannot extend a lease. File tools stay inside the project in every mode. Host commands do not.

## Workspace boundaries

| Tool | Local behavior |
| --- | --- |
| `fs.read` | Read a project-relative UTF-8 file up to 24 KiB. Optional `offset` (1-based start line) and `limit` return a numbered line range with a continuation hint. Larger files return a bounded prefix and truncation hint; old calls without options keep raw text for small files. |
| `fs.write` | Create parent directories if needed and replace a bounded text file using a sibling staging file. New files request mode 0600. Existing ordinary permission bits are preserved. |
| `fs.edit` | Replace an exact `old` string with `new`, or every occurrence when `replace_all` is `true`. Fails without writing on a missing or ambiguous match. |
| `fs.apply_patch` | Apply a single-file unified diff with one or more hunks atomically. Any malformed hunk or mismatch fails without writing. |
| `fs.grep` | Search under a relative path with a literal or regex pattern, optional glob, context lines and result limit. Ignores `.git`, `node_modules` and sensitive names; returns `path:line: text`. |
| `fs.glob` | List relative files matching a glob under a relative path, ignoring `.git`, `node_modules` and sensitive names. |
| `fs.list` | List directory entries at a relative path, ignoring `.git`, `node_modules`, sensitive names and symbolic links. |
| `sandbox.exec` | Available by default in the CLI as `sandbox_exec`. Each command runs directly under the host account using `/bin/sh`. Optional `cwd` selects a relative workspace directory. The shared protocol name does not imply sandboxing. |

The adapter resolves the root once and checks its identity before each operation. The filesystem root is rejected. File tools reject absolute paths, traversal, backslashes, empty segments, hidden components, symbolic links, multiply linked files, special files, NUL bytes and invalid UTF-8. They also reject common SSH private key names and files ending in `.key`, `.pem`, `.p12` or `.pfx`. These checks cannot identify every secret. A missing file returns `NOT_FOUND`. A denied or failed file operation returns `ACCESS_DENIED`. Search and edit results use `NOT_FOUND`, `NO_MATCH`, `AMBIGUOUS_MATCH`, `INVALID_PATCH`, `PATCH_FAILED` or `NOT_A_DIRECTORY` where applicable.

The CLI [review policy](cli.md#when-friday-asks) automatically authorizes ordinary reads, searches and edits, even in scripts. Friday asks before reading or writing credential-like paths and before changing build files, package manifests, shell scripts or automation directories. `fs.edit` and `fs.apply_patch` follow the same write review as `fs.write`; searches are read-only and skip sensitive paths. Blank replacements and shebang content also require review. The policy uses patterns, so treat every ordinary write as a real replacement. It does not inspect executable mode or calculate how much text a replacement removes. A Body restriction still applies after approval.

A same-directory rename makes the replacement visible in one step. It can replace file metadata such as ownership or extended attributes. The identity checks reduce accidental races but do not provide OS confinement against hostile concurrent filesystem changes. Avoid concurrent writers and review changes in version control.

## Local terminal

```sh
friday chat --local
FRIDAY_LOCAL_EXEC=0 friday chat --local
```

The first command offers the terminal tool. [Routine inspections](cli.md#automatic-terminal-inspections) run without a prompt. The second disables the tool. An unset value or `1` offers it. Other values disable it. Full trust (`--trust`) skips confirmations for all enabled tools during this invocation. Each shell starts in the project directory. Directory and environment changes do not carry over between calls. The child starts with a fixed PATH and no inherited model key, SSH agent socket or shell variables. Standard input is closed. Cancellation terminates the command's process group.

A command may run for 10 minutes. After that Friday terminates it and returns the output so far with the reason, so the model can choose another way. Up to 24 KiB of output goes to the model as it is. For longer output the model gets the first 16 KiB, the last 8 KiB and the path of a private temporary file with everything, which it can read with further commands. The files are deleted when the session closes. A command that writes more than 1 GB is terminated to protect the disk, and the oldest files go once all of them together pass 1 GB. A background process started with `&` does not hold the call. Send its output to a file, because Friday stops listening two seconds after the shell exits.

The CLI and execution adapters share a command grammar. Supported commands use fixed scripts with positional arguments. Directory listings check each requested path component for symbolic links. The checks cannot prevent races with concurrent filesystem changes.

For automatic Git status, Friday disables optional locks, the pager, filesystem monitoring, hooks, lazy fetching and submodule discovery. It skips system and global Git configuration. A project with configured filters or `core.worktree` returns `ACCESS_DENIED` for this shortcut. These inspection limits also apply in trusted sessions. Git output can differ from your interactive shell. Git must be installed on the execution host or in the selected image. See [Git status](https://git-scm.com/docs/git-status) and [Git configuration](https://git-scm.com/docs/git-config).

A local command can read other files accessible to your account, change directories, contact the network or launch independent processes. It can cause effects outside the project. The Docker setting `FRIDAY_BODY_EXEC` is independent of local execution.

For isolated work use `friday chat --docker` or `friday chat --ssh dev-server`. These sessions start in an empty disposable container. They do not mount the current project. See [managed workspaces](commands.md#start-docker-directly).

## SDK and upgrades

```ts
import { createFridaySession } from '@friday/agent'

const session = createFridaySession({
  baseURL, apiKey, model,
  root: trustedProjectDirectory,
  grants: ['fs.read'],
  prompt: {},
})
await session.send('Read README.md and summarize the setup steps.')
```

The SDK grants no tools by default. A standalone `LocalBody` still requires `exec: true` for terminal support. With local file grants, the host chooses the root, which defaults to the current directory. For an explicit adapter, create a `LocalBody` from `@friday/body` with a trusted scope and pass that same scope to the agent. Hosts own the lifetime of injected adapters and should call `close()` when finished. Use an explicitly isolated Body per tenant session in a service. Non-local tenant scopes require an explicit adapter.

Earlier model profiles using `body.type` or `hands.type` with the old virtual marker remain readable. A version 1 registry selecting that marker now resolves to local. Reading settings does not rewrite them. Review the selected destination before running an upgraded script. A previously saved custom destination named `local` conflicts with the reserved name and must be renamed using the prior release before upgrade. Keep a backup of the registry. Explicit requests for the former test destination fail. Old SDK `files` and `env` fixture arguments are rejected to avoid accidentally granting host access.
