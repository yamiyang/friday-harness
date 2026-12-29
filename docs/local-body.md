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

Try asking Friday to create a new `hello.txt` with the text `Hello, world!`. Review the exact path and contents. Answer `y` to allow that one write. Read the file back, exit with `/exit` and inspect it from your terminal. Approved changes survive exit. Friday does not undo an earlier write when a later step fails.

## Workspace boundaries

| Tool | Local behavior |
| --- | --- |
| `fs.read` | Read a project-relative UTF-8 file up to 24 KiB. The result may enter the model context and run history. |
| `fs.write` | After approval, create parent directories if needed and replace a bounded text file using a sibling staging file. New files request mode 0600. Existing ordinary permission bits are preserved. |
| `sandbox.exec` | Disabled by default. If enabled, an approved command runs directly under the host account using `/bin/sh`. The shared protocol name does not imply sandboxing. |

The adapter resolves the root once and checks its identity before each operation. The filesystem root is rejected. File tools reject absolute paths, traversal, backslashes, empty segments, hidden components, symbolic links, multiply linked files, special files, NUL bytes and invalid UTF-8. They also reject common SSH private key names and files ending in `.key`, `.pem`, `.p12` or `.pfx`. These checks cannot identify every secret. A missing file returns `NOT_FOUND`. A denied or failed file operation returns `ACCESS_DENIED`.

Each write requires its own interactive review. JSON mode, redirected input and EOF cannot grant permission. A same-directory rename makes the replacement visible in one step. It can replace file metadata such as ownership or extended attributes. The identity checks reduce accidental races but do not provide OS confinement against hostile concurrent filesystem changes. Avoid concurrent writers and review changes in version control.

## Optional host commands

```sh
FRIDAY_LOCAL_EXEC=1 friday chat --local
```

Only enable this for commands you understand. Friday shows the command before execution. The child starts with a fixed PATH and no inherited model key, SSH agent socket or shell variables. Standard input is closed. The combined output limit is 24 KiB. Cancellation, overflow and a 30-second timeout request termination of the command's process group.

An approved command can read other files accessible to your account, change directories, contact the network or launch independent processes. It can cause effects outside the project. The Docker setting `FRIDAY_BODY_EXEC=1` grants no host shell authority.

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

The SDK grants no tools by default. With local file grants, the host chooses the root, which defaults to the current directory. For an explicit adapter, create a `LocalBody` from `@friday/body` with a trusted scope and pass that same scope to the agent. Hosts own the lifetime of injected adapters and should call `close()` when finished. Use an explicitly isolated Body per tenant session in a service. Non-local tenant scopes require an explicit adapter.

Earlier model profiles using `body.type` or `hands.type` with the old virtual marker remain readable. A version 1 registry selecting that marker now resolves to local. Reading settings does not rewrite them. Review the selected destination before running an upgraded script. A previously saved custom destination named `local` conflicts with the reserved name and must be renamed using the prior release before upgrade. Keep a backup of the registry. Explicit requests for the former test destination fail. Old SDK `files` and `env` fixture arguments are rejected to avoid accidentally granting host access.
