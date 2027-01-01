<div align="center">
  <h1>Friday Harness</h1>
  <p><strong>A TypeScript runtime for coding agents that can act, pause, and recover.</strong></p>
  <p><strong>Friday Harness</strong> &nbsp;·&nbsp; <a href="https://github.com/yamiyang/friday-being">Friday Being</a> &nbsp;·&nbsp; <a href="https://github.com/yamiyang/friday">Friday Chat</a></p>
  <p><a href="https://github.com/yamiyang/friday-harness/actions/workflows/core.yml"><img src="https://github.com/yamiyang/friday-harness/actions/workflows/core.yml/badge.svg?branch=main" alt="Build and tests on main"></a></p>
</div>

[Website](https://yamiyang.github.io/friday-harness/) · [Quick start](#quick-start) · [CLI](docs/cli.md) · [Node.js SDK](docs/sdk.md) · [Architecture](docs/architecture.md)

**Friday is a modular stack for agents that act, remember, and adapt.** Friday Harness is its execution engine. Use the CLI in a project or embed the runtime in a Node.js service. You choose the model, the workspace, and the actions that need approval.

## The Friday ecosystem

| Start with                                                   | When you want to…                                                               |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| **[Friday Harness](docs/sdk.md)**                              | Build a coding agent or run one against a project from your terminal.           |
| **[Friday Being](https://github.com/yamiyang/friday-being)** | Give an agent an identity, private memory, and a daily rhythm across sessions.  |
| **[Friday Chat](https://github.com/yamiyang/friday)**   | Talk to your agents, manage their memories, and review tool calls in a browser. |

Chat bundles Being. Being runs tasks through Harness. You can start at any layer.

## Quick start

Install the [preview](docs/releasing.md) from npm with **one** of these names. Use Node.js 22.18 or later.

[`friday-harness`](https://www.npmjs.com/package/friday-harness) · [`@kinyo/harness`](https://www.npmjs.com/package/@kinyo/harness)

```sh
npm install -g friday-harness@next
# or
npm install -g @kinyo/harness@next
```

Both install `friday`. The `friday-harness` package forwards to the same version of `@kinyo/harness`. The same package exports the Node.js SDK, `/body` and `/a2a`. Remove the previous global package before switching names to avoid a command conflict.

Set `FRIDAY_BASE_URL`, `FRIDAY_MODEL` and `FRIDAY_API_KEY` for an [OpenAI-compatible endpoint](docs/compatible.md). Run `friday init` once, then `friday chat`. If you already have a Friday profile, start with `friday chat`.

To run from source on macOS or Linux, use Node.js 22.23.2 and pnpm 11.20.0.

```sh
git clone https://github.com/yamiyang/friday-harness.git
cd friday-harness
pnpm install --frozen-lockfile --ignore-scripts
pnpm start
```

Try **“Check git status and explain what changed.”** Type `/exit` to quit. For a global install, follow the [CLI guide](docs/cli.md#install-the-package).

> **Shared LocalBody by default.** Use `friday chat --no-body` to disable workspace access. Ordinary edits persist in the current project. Files the model reads can reach your provider. Sensitive operations require approval. An approved shell command runs with your account permissions. [Review the boundaries](docs/local-body.md).

## One agent, different workspaces

The model proposes an action. The runtime checks permissions and records the decision. A **Body** executes the approved operation where you choose.

```sh
friday run "Summarize the changes in this branch"
friday chat --docker
friday chat --ssh dev-server
```

The Docker and SSH commands start disposable containers with empty workspaces. SSH uses an existing OpenSSH alias and requires Node.js and Docker on the target. [Save a destination](docs/commands.md) or [connect a running worker](docs/remote-body.md).

## What if a worker fails halfway through a write?

A patch lands, but the worker disconnects before reporting success. Retrying could apply the change twice.

Friday records the proposal, approval, and observed result separately. **Replay** reconstructs the run without calling a model or tool. **Recovery** checks the evidence before continuing and flags uncertain writes for review. The [offline tests](docs/testing.md) exercise this handoff with two simulated workers.

## Embed Friday

Use [`createFriday` or `createFridaySession`](docs/sdk.md) for a single task or an ongoing conversation. Compose model, context, and tool providers directly, or package them as a plugin. Build the standalone SDK with `pnpm pack:sdk`.

## Contributing

Run `pnpm test` for offline checks with scripted models. Changes start with a failing test and must keep 100% unit coverage. See the [development guide](docs/development.md) and [engineering handbook](docs/README.md).

This repository has no license yet.
