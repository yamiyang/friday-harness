# CLI conventions and Body selection

[Handbook](README.md) / Command line

Both `friday` and `fridai` run the same executable. This guide defines the command grammar for every feature. The [command registry](../packages/cli/src/syntax.ts) owns the usage lines, option allowlists and help text.

## Grammar

Use a top-level verb for a task and a singular resource followed by a verb for management. Put the stable resource name before options that describe the destination.

```text
friday <command> [arguments] [options]
friday <resource> <action> [name] [options]
friday help [command [action]]
```

- Use lowercase names and long options. Reserve `-h` for help and `-V` for the version. `friday help body add` and `friday body add --help` print the same reference. Unknown commands fail.
- Option order is flexible. A given option may appear only once. Use `--` before a literal prompt that begins with a dash.
- `run` accepts one prompt. `chat` takes input from a terminal. Both accept `--model ID`, `--verbose`, `--trust` and one Body selector. `doctor` still probes the model without starting any Body. `init` creates the provider profile and `worker` starts the standalone HTTP worker.
- Single-result commands `run`, `doctor` and Body management accept `--json`. This writes a single JSON value on stdout. JSON errors carry `status` and `output`. Human diagnostics go to stderr. JSON and verbose output are mutually exclusive. These modes never prompt. Routine file edits still run. Sensitive actions require an explicit `--trust` flag in noninteractive use.
- Return 0 for successful completion or normal chat exit, 1 for a failed task or probe, and 2 for command, configuration, connection startup or cleanup errors. A failure to start the selected Body stops the command.

## Select a workspace

| Selector | Where operations run | Lifetime |
| --- | --- | --- |
| `--local` or `--body local` | [Shared LocalBody](local-body.md) in the current project (default) | Files persist after exit |
| `--no-body` | No workspace or terminal, even with a saved default | One invocation |
| `--docker` or `--body docker` | Local Docker Engine | One invocation |
| `--ssh dev@build` | Docker on the SSH destination | One invocation |
| `--remote` or `--body remote` | [Standalone HTTP worker](remote-body.md) | Worker lifetime |
| `--body NAME` | A configured target | Fresh workspace per invocation |

An explicit selector overrides the saved default for that command. Without a selector, the saved default applies. Without a saved default, Friday uses the current directory. Local reads can reach the provider and approved writes persist. Two selectors in one command are an error. Managed Docker and SSH chats reuse one container per invocation. The next invocation starts with an empty workspace.

```bash
friday body add build --ssh dev@build-box
friday body list
friday body show build --json
friday body use build
friday body show
friday body use local
friday body remove build
```

These commands work offline without a model profile. `add` records a target without connecting or making it the default. `list` marks the selected entry with an asterisk. `show` without a name describes the selection. `use` changes the default for both aliases. Select another target before removing the active one. Built-ins are reserved.

Names are case-sensitive and contain up to 64 ASCII letters, digits, dots, underscores or hyphens. Start with a letter or digit. The versioned registry lives in `~/.friday/bodies.json`. Writes replace the file by private temporary file and rename. The file stores destinations and optional image IDs. Keep credentials in OpenSSH or a secret manager. See [upgrade behavior](local-body.md#sdk-and-upgrades) for legacy profiles and reserved names.

## Work in the current directory

```sh
friday chat
friday run --local "Summarize README.md"
friday body use local
```

The CLI grants [shared access](sdk.md#grant-access-to-a-body) for this invocation and revokes it on exit. Use `friday body mode` to save [full trust or a lease](local-body.md#choose-how-much-access-to-lend) instead. Use `friday chat --no-body` to opt out. This selector cannot be combined with `--trust`. Use a trusted project. Ordinary file edits run automatically. Simple [terminal inspections](cli.md#automatic-terminal-inspections) run automatically. Other commands and sensitive operations prompt by default. Use `friday chat --trust` or `friday run --trust "Run the tests"` to skip confirmations for that invocation. Set `FRIDAY_LOCAL_EXEC=0` to remove the local terminal. See [review rules](cli.md#when-friday-asks). A host command can reach outside the project. See [LocalBody](local-body.md) for limits.

## Start Docker directly

Use a Linux Docker Engine with the default local socket and permission to run the Docker CLI. Docker Desktop must expose a compatible Linux engine. The worker uses a fixed executable search path. It does not forward shell variables or mount the project. It resolves the [pinned Alpine image](remote-body.md#try-it-on-one-linux-host) and pulls it through the daemon on a cache miss. The bootstrap can therefore require registry access. The sandbox itself has no external network.

For a custom toolchain, prepare a trusted image on the Docker host. Pass its full immutable local ID, including the `sha256:` prefix, with `body add NAME --docker --image ID` or `body add NAME --ssh TARGET --image ID`. Explicit image IDs are never pulled. Check the [image requirements and limits](remote-body.md).

## Start Docker over SSH

The client needs OpenSSH. The Linux target needs noninteractive SSH access, Node.js 22.18 or newer on PATH, Docker, a POSIX shell, mktemp, head and sha256sum. Use a trusted alias from [OpenSSH configuration](https://man.openbsd.org/ssh_config) for custom ports, identity files or jump hosts. Confirm the server fingerprint through a trusted channel and provision its known host key first. A password prompt or an unknown host fails closed.

The client uses one SSH session with strict host checking, no TTY, no agent forwarding and no extra listener. It sends the bundled worker to a private temporary directory, verifies the transfer digest, and exchanges framed requests on standard input and output. The remote machine needs no Friday installation or model key. Login scripts must leave stdout clean. On normal shutdown, the worker removes the container and the remote shell removes the directory. Abrupt termination can interrupt cleanup. The container has a one-hour lifetime backstop.

After [configuring the model](cli.md), the following commands can incur provider charges.

```bash
friday chat --docker
friday chat --ssh dev-server
friday body add lab --ssh dev-server
friday chat --body lab
friday body use lab
friday chat
friday body use local
```

The workspace starts empty. Ask the agent to create a file and read it in the same chat. For managed Docker and SSH only, `FRIDAY_BODY_EXEC=1 friday chat --body lab` enables the shell tool. The same review rules apply to all destinations. For the standalone HTTP worker, only the worker host can enable the shell. Read paths and tool results may reach your model provider.

## Troubleshooting

- `USAGE` indicates invalid options, conflicting selectors or missing arguments. Check `friday help run` or `friday help body add`.
- `INVALID_REGISTRY` stops selection before dispatch. Check the registry version, selected name, unique entries and allowed fields.
- `BODY_UNAVAILABLE` means the workspace could not start. For local work, start in an accessible project directory below the filesystem root. For container destinations, check Docker daemon access, the image, the known host key, noninteractive SSH access and the remote Node.js version.
- `CLEANUP_FAILED` means shutdown reported an error. Inspect the execution host before repeating any work.
- Use `/reconcile` to inspect the original execution after a turn stopped during a write. A severed SSH session cannot recover a lost in-memory receipt. A new connection starts a fresh workspace.
