# Friday Harness CLI

[Handbook](README.md) / Command line

The CLI runs the headless SDK in the same Node.js process. A model endpoint can receive real requests. The default [LocalBody](local-body.md) works in your current directory. Use `--docker` for a local container or `--ssh dev-server` for a container on a trusted Linux host. Use the [command reference](commands.md) for local Docker, SSH, saved targets and standalone HTTP workers. File reads may send project contents to the provider.

## Install from GitHub Actions

Use Node.js 22.18 or later. Download a verified build from [GitHub Releases](https://github.com/yamiyang/friday-harness/releases). A manual [CI install link](https://github.com/yamiyang/friday-harness/actions/workflows/ci-install.yml) provides the archive and checksum without publishing to npm.

```sh
shasum -a 256 -c kinyo-harness.tgz.sha256
npm install -g --ignore-scripts ./kinyo-harness.tgz
friday --help
```

## Install the package

For the npm preview, choose `npm install -g friday-harness@next` or `npm install -g @kinyo/harness@next`. Both provide the same `friday` command and SDK. Remove an older global CLI before switching. Keep your existing `~/.friday/config.json` and `FRIDAY_*` variables.

To build directly from this checkout:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm pack:npm
npm install -g --offline --ignore-scripts ./dist/npm/kinyo-harness.tgz
friday --help
```

## First session

After global installation, start with `friday init`. To work directly from a checkout, build the local CLI first.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm exec friday --help
```

Use `pnpm exec friday` for the local binary. For a shorter command in the current shell, add the workspace binaries to your temporary path.

```bash
export PATH="$PWD/node_modules/.bin:$PATH"
friday init
```

Edit only `provider.baseURL` and `provider.model` in `~/.friday/config.json`. Include the API version prefix when your provider requires one. Friday appends `/chat/completions`. Choose a model that supports function calling.

Enter a trusted project directory. Run `friday body show` to check your selected destination. A fresh install uses the current directory. Use `--local` to override a previously saved destination for one command.

Load the named variable through your secret manager or use a hidden Bash prompt. The next commands can incur provider charges.

```bash
read -rs -p 'Gateway API key> ' FRIDAY_API_KEY
export FRIDAY_API_KEY
friday doctor
friday chat
unset FRIDAY_API_KEY
```

In chat, ask Friday to create `hello.txt` with the text `Hello, world!`. This ordinary edit runs without a prompt. Ask Friday to read the file back in the same chat. Type `/exit` or press Ctrl+D to finish. Local writes remain on disk after exit.

Use `friday chat --docker` for an empty disposable Linux container or `friday chat --ssh dev-server` for Docker on a trusted SSH host. The [command reference](commands.md#select-a-workspace) explains how defaults work in the current release.

## Command reference

| Command | Behavior |
| --- | --- |
| `friday init` | Create a profile using any supplied `FRIDAY_BASE_URL` and `FRIDAY_MODEL` or safe placeholders. Refuse to overwrite an existing file. Create a private directory and request file mode 0600. |
| `friday doctor` | Send one tool-free model request with a 64-token output reservation. This checks authentication and model access. It does not validate tool support. |
| `friday run "prompt"` | Run a single task. Use `--` before a prompt starting with a dash. |
| `friday chat` | Start a multi-turn terminal session. Require a TTY for input, output and diagnostics. |
| `friday worker` | Start a loopback Docker worker. No model profile is loaded. |
| `friday body <action>` | Manage saved destinations. See [Body selection](commands.md#select-a-workspace). |
| `friday help <command>` | Show command-specific usage and accepted flags. |
| `friday --version` | Report the installed package version. |
| `friday --help` | Print offline help without opening a profile. |

- Choose one of `--local`, `--body NAME`, `--docker`, `--ssh TARGET` and `--remote` on `run` or `chat`. Omitting all selectors uses the selected default.
- `--remote` selects a configured Docker worker for `run` or `chat`. In chat, use `/reconcile` to inspect a write that was running when its turn reached the time limit. A new prompt cannot replay it.
- `--model ID` overrides the selected model for this invocation. It never edits your profile.
- `--verbose` adds tool requests, step count, charged output tokens and elapsed time on stderr. Chat always shows the summary. Use `--verbose` in an interactive session for longer tool previews. Elapsed time includes time spent reviewing a write.
- `--json` on `run` and `doctor` emits one JSON record on stdout, suppresses streaming display and never prompts. Ordinary writes still run. Sensitive actions are denied unless you pass `--trust` to `run`. It cannot be combined with `--verbose`.
- Exit status 0 indicates a successful command or normal chat exit. Status 1 indicates a failed single task or probe. Status 2 indicates invalid arguments, configuration, terminal or local errors.

For example, `friday run "Say hello" --json` could return the following record.

```json
{"model":"example-model","status":"completed","output":"Hello","steps":1,"used":3}
```

The `used` field is the charged output budget. Missing provider usage consumes the reserved amount. Text deltas are provisional until a response completes. Use JSON mode and check the exit status for automation.

## Configuration and trust

If no profile exists, set `FRIDAY_BASE_URL`, `FRIDAY_MODEL` and `FRIDAY_API_KEY` for an environment-only run. An existing profile selects the endpoint and the key variable together. Invalid profiles fail locally. The CLI accepts optional `provider.timeoutMs` and `provider.tokenParameter`. Use `max_tokens` for legacy gateways or `stream: false` for JSON-only endpoints. See the [wire protocol](compatible.md) for details.

Keep profiles under your control. Never put a key in a prompt, command argument, URL or JSON file. The CLI rejects a literal `apiKey` property. Only the named environment variable supplies the authorization header. The gateway sees user messages, prior answers and current tool observations. Managed Docker and SSH workspaces start without your host project or shell variables.

### When Friday asks

| Action | Default with a terminal | Default in JSON or redirected mode | `--trust` |
| --- | --- | --- | --- |
| Read or update ordinary project files, list a directory or check Git status | Run | Run | Run |
| Read a credential path, edit a manifest, clear a file or run other commands | Ask | Deny | Run |
| Use a disabled tool or violate Body restrictions | Block | Block | Block |

Run `friday chat --trust` for a fully trusted session or `friday run --trust "Run the tests"` for one task. Chat displays **FULL TRUST**. No confirmation is required, even for host commands. The setting expires on exit. Model messages, tool results and text after `--` cannot select the flag. For untrusted prompt text, use `friday run -- "$prompt"`.

Without the flag, a review shows the destination and exact arguments. Only `y` or `yes` approves that action. Ctrl+D denies it and closes chat. Earlier edits remain if a later step fails. The [review policy](../packages/cli/src/permissions.ts) matches file names and content patterns. It cannot detect every secret or predict the effect of code. Use a narrow trusted workspace and review the resulting diff.

The local terminal starts a fresh noninteractive `/bin/sh` per command. A command can read files outside the workspace, contact the network and return output to the provider. Use `FRIDAY_LOCAL_EXEC=0 friday chat` to remove the local terminal, including in full trust mode. See [host command limits](local-body.md#local-terminal).

### Automatic terminal inspections

When a terminal is available, Friday checks the entire command. Examples include `ls -la`, `ls -lh ./src/`, `pwd`, `git --version`, `git status -sb` and `git status --porcelain=v2`. See the [supported arguments](../packages/body/src/inspection.ts). Directory listings accept one simple relative path. A symbolic link in that path blocks the inspection. The command output can reach your provider.

Pipes, redirection, substitutions, command chains, newlines, environment overrides, unsupported flags and other commands require review. For example, `pwd` runs immediately and `pwd > path.txt` prompts. Use the file tools for text reads and edits. Git inspections skip submodule changes. See [execution limits](local-body.md#local-terminal).

### Terminal colors

Interactive `chat` and `run` use the following labels on stderr. The answer itself streams to stdout.

| Label | Color | Meaning |
| --- | --- | --- |
| ✦ Thinking… | Purple | The request started. Provider progress text appears underneath as it arrives. |
| ↳ Tool | Cyan | A proposed call, with a file path or recognized inspection when available |
| Approve | Yellow | Check the destination and exact arguments before answering |
| ↳ Result | Cyan or red | A committed tool observation. Red marks a nonzero exit or file error. |
| ● Friday | Green | The first text chunk of a response |
| Friday Harness failed | Red | The task ended with an error |

With `provider.stream` set to `true`, the CLI displays nonempty `reasoning_content` or `reasoning` strings from the gateway as they arrive. New CLI profiles request streaming by default. A single JSON response can only show the supplied text once it arrives. If neither field is available, the label alone indicates activity. Friday never synthesizes missing progress. These fields stay out of the final answer, conversation history, tool arguments and follow-up requests.

A tool request can be denied or fail before execution. Friday shows **Result** only after an observation is committed. A verified receipt from `/reconcile` appears once. File reads show a preview and writes show the receipt. A command shows its final exit code and combined output. A nonzero exit can still be followed by a successful model response.

| Interactive mode | Maximum preview lines | Maximum preview characters |
| --- | ---: | ---: |
| Default | 8 | 1,200 |
| `--verbose` | 40 | 4,096 |

The first limit reached clips the display. The full tool observation still goes to the model. Sensitive file reads hide the file body in the preview. Friday removes terminal controls and masks known provider and Body keys in the new display text. Common credential assignments and private key blocks are masked in tool previews. Filters can miss sensitive content. Only use trusted projects and avoid sharing a terminal that displays private data.

Set `NO_COLOR=1` or `TERM=dumb` to keep labels without ANSI styling. Redirecting any terminal stream suppresses progress text and tool previews, including with `--verbose`. JSON mode emits a single result record. `doctor` never displays model progress or tool output.

## Session API

The CLI calls `createFridaySession(options)` from `@friday/agent`. Each `await session.send(prompt, review)` starts a new budget and journal. The optional async `review(action)` callback receives a copy of the proposed action. Only a literal `true` approves it. The CLI sets `reviewReads: true` so that its policy checks reads as well as writes. SDK hosts keep their own review callback and grants. An optional fourth `AbortSignal` argument cancels the active turn, and SDK hosts can schedule turns with the [priority queue](sdk.md#turn-queue-and-priorities) and proactive [budgets](sdk.md#budgets-and-reminders). Concurrent turns fail with `BUSY`.

The session sends completed user and assistant pairs as separate roles, trimming the oldest whole pairs when necessary. Failed turns and raw prior tool traces stay out of subsequent messages. Conversation history is discarded when the CLI exits. Docker files last until their worker container exits. Persistent replay remains future work.
