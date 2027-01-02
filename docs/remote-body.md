# Run a remote Docker Body

[Handbook](README.md) / Phase 3

For automatic local or SSH deployment, see [managed workspaces](commands.md). This guide covers the standalone HTTP service.

One worker owns one disposable Linux container and one session. The Brain runs the model loop and applies the host review policy. The worker needs a separate Body token and Docker access. Keep the model key on the Brain. The default CLI uses the [current project](local-body.md). Select the HTTP worker explicitly.

## Try it on one Linux host

Use the same Friday Harness build on both ends, Node.js 22.18 or newer, and a local Linux Docker Engine. The worker invokes the Docker CLI from a fixed system path with the default local socket. The worker account must already be authorized for that daemon. Run on a dedicated host you trust. Never expose the daemon or mount its socket in the container.

The following Bash session prepares the same pinned Alpine image used by CI. It has BusyBox and no project files. For a different toolchain, supply a trusted local Linux image with no declared volumes, secrets or health checks. It must support UID 65534, /bin/sleep, /bin/sh, dirname, mkdir and cat. Review image contents and metadata before use.

```bash
image=alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
docker pull "$image"
export FRIDAY_BODY_IMAGE="$(docker image inspect --format '{{.Id}}' "$image")"
export FRIDAY_BODY_SCOPE='{"tenant":"personal","workspace":"demo","principal":"developer","session":"example-1"}'
export FRIDAY_BODY_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
export FRIDAY_BODY_URL=http://127.0.0.1:8787
(unset FRIDAY_API_KEY && exec friday worker) &
worker_pid=$!
```

Wait for the listening message. Run this example from a clean shell with no other credentials. Keep tokens out of command arguments and shell traces. For sensitive environments, inject the worker variables with a service manager or secret manager. See [CLI setup](cli.md) for the Brain profile. The next command uses your configured model and may incur charges.

```bash
friday chat --remote
```

Ask it to write a line to `src/hello.txt`, then ask it to read the file. Use `/exit` to leave the chat. A second client with the same scope and token can still see that worker's files. Stop the worker when finished.

```bash
kill -TERM "$worker_pid"
wait "$worker_pid"
unset FRIDAY_BODY_TOKEN
```

To allow commands as well as file operations, set `FRIDAY_BODY_EXEC=1` in the worker environment before starting it. The CLI [review rules](cli.md#when-friday-asks) apply. Recognized terminal inspections run automatically. Other shell commands prompt by default. Full trust cannot enable a tool that the worker disabled. A command can change any accessible container state and leave processes running for the rest of that session. Use a fresh worker when the trust boundary changes. The model may see all returned output.

## Connect two machines

1. On the Linux execution machine, provision a fresh random token and a unique scope. Start `friday worker` with those variables and the image ID. It listens on IPv4 loopback. Set `FRIDAY_BODY_PORT` to change the default port of 8787.
2. On the Brain, provision the same scope and Body token through a secret manager. Give each worker its own token of 32 to 128 letters, digits, underscores or hyphens. Use at least 32 random bytes encoded as hex. Never reuse the provider key.
3. Forward a local port over SSH to the worker. Verify the host identity. Keep the tunnel running.

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18787:127.0.0.1:8787 user@worker-host
```

In another terminal on the Brain, point the client at the forwarded port.

```bash
export FRIDAY_BODY_URL=http://127.0.0.1:18787
friday run --remote "Read src/hello.txt" --json
```

The client also accepts an HTTPS origin behind a trusted TLS terminator. It rejects other cleartext hosts, credentials embedded in URLs, extra paths and redirects. Keep the service private. The token authorizes direct calls to the worker's entire enabled tool set for this session. Only a trusted Brain may hold it. Human review happens in the Brain, so a token holder can call enabled tools directly.

## SDK

After building the workspace, create one adapter per worker session. Pass the same binding to the SDK with a fresh run ID. The example only constructs a session and connects to the worker. Calling `send` contacts the provider.

```ts
import { connectRemote, settings } from '@friday/body'
import { createFridaySession } from '@friday/agent'

const auth = settings(process.env)
const body = await connectRemote({ ...auth, url: process.env.FRIDAY_BODY_URL! })
const session = createFridaySession({
  body,
  scope: { ...auth.scope, run: crypto.randomUUID() },
  baseURL: process.env.FRIDAY_BASE_URL!,
  model: process.env.FRIDAY_MODEL!,
  apiKey: process.env.FRIDAY_API_KEY!,
  grants: ['fs.read', 'fs.write', 'fs.edit', 'fs.apply_patch', 'fs.grep', 'fs.glob', 'fs.list'],
  prompt: { projectRules: 'Use paths relative to /workspace.' },
})
```

Workers advertise `fs.read`, `fs.write`, `fs.edit`, `fs.apply_patch`, `fs.grep`, `fs.glob` and `fs.list`; the optional command tool adds `sandbox.exec` and requires a host definition with name `sandbox.exec`, fields `['command', 'cwd']`, optional `['cwd']`, `write: true` and `approval: true`, plus a host grant and worker opt-in. A missing review callback denies approval. The file and search tools run against the container workspace with the same bounded semantics as LocalBody; edit and patch are validated before the single atomic replacement.

## Limits and recovery

| Resource | Contract |
| --- | --- |
| Lifetime | The CLI shuts down after 3,550 seconds or on SIGINT or SIGTERM. Docker runs a 3,600 second sleep with automatic removal. SDK hosts must call `close()` on their server. |
| Files | A fresh 64 MiB tmpfs at /workspace and a 16 MiB tmpfs at /tmp. Use relative paths without parent segments. File helpers reject symlinks on the path. No host project or bind mount is supplied. |
| Container | Read-only root, UID and GID 65534, all capabilities dropped, no new privileges, no external network, one CPU, 256 MiB memory, 64 processes. Docker shares the host kernel. |
| I/O | UTF-8 text. Each argument is limited to 24 KiB. Longer output reaches the model as its first 16 KiB and last 8 KiB. The rest is not kept, so redirect it to a file in the workspace if you need it. Paths are limited to 1,024 UTF-16 code units. RPC messages are capped at 192 KiB. |
| Timing | Five seconds per HTTP request, 11 minutes for client polling, 10 minutes per command, 30 seconds for other Docker CLI calls. After a timeout, an engine error, more than 1 GB of output or an active cancellation, everything running in the container is killed and its files stay. The container is removed only if it no longer answers. Start a fresh worker after that. A network disconnect alone does not cancel work. |
| Receipts | One active operation. The latest 256 execution records in memory, including cancellation tombstones. The oldest finished record goes first. Uncertain writes are never replayed automatically. |

If the reply to a write is lost, Friday asks the original worker once for the receipt. Without one the model is told that the outcome is unknown and has to check before repeating anything. The turn continues either way. Only a turn that was stopped during a write blocks further prompts. Use `/reconcile` or `session.reconcileBody(review)` to settle it with the original receipt. A worker restart loses its workspace and receipts. The old adapter rejects the replacement instance.

See [ADR 005](decisions/005-remote.md) for the protocol and trust model and [Docker tmpfs](https://docs.docker.com/engine/storage/tmpfs/) for storage limitations, including possible host swap.
