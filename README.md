<div align="center">

# FridAI

**A headless TypeScript runtime for coding agents that can pause, recover, and explain what happened.**

[Website](https://yamiyang.github.io/friday/) · [Command reference](docs/commands.md) · [CLI guide](docs/cli.md) · [Docker worker](docs/remote-body.md) · [Body protocol](docs/body.md) · [Architecture](docs/architecture.md) · [Connect a model](docs/compatible.md) · [Engineering handbook](docs/README.md) · [Contributing](#contributing)

</div>

**[LocalBody](docs/local-body.md) by default · Docker and SSH on demand** &nbsp; | &nbsp; [CI](https://github.com/yamiyang/friday/actions/workflows/core.yml) · [Run the demo](examples/demo.mjs) · [Test evidence](docs/verification.md)

## Quick start

Use Node.js 22.18+ and npm on macOS or Linux. Install both CLI aliases from the [verified GitHub build](https://github.com/yamiyang/friday/releases/tag/ci-52534448887).

```sh
npm install -g --ignore-scripts https://github.com/yamiyang/friday/releases/download/ci-52534448887/fridai.tgz
friday init
```

Already configured? Skip initialization. Set the OpenAI-compatible API root and model in `~/.friday/config.json`. Export `FRIDAY_API_KEY` through your secret manager or shell. Run the following from a **trusted project directory**. Model requests can incur charges.

```sh
friday doctor
friday body show
friday chat
```

**Upgrading from a virtual workspace?** The new default uses your current directory. File reads may send contents to your provider. Edits persist after exit. A saved Docker, SSH or remote selection still wins. Use `friday chat --local` to select the project for one session. See [LocalBody boundaries](docs/local-body.md) and [installation and verification](docs/cli.md#install-from-github-actions).

Try asking Friday to create a new `hello.txt` containing `Hello, world!`. Ask Friday to read it back. Type `/exit` and inspect the file yourself.

### Choose when Friday asks

**Ordinary reads and edits run automatically**, including in JSON mode. Simple inspections like `ls -la`, `pwd` and `git status -sb` run immediately. Friday asks before accessing likely credentials, changing key files like `package.json`, clearing a file or running other commands. Piping, redirecting or chaining commands also triggers review. Without a live terminal, sensitive actions are denied by default.

The local terminal is available immediately. Commands run in a fresh `/bin/sh` with your account permissions and can reach other directories and the network. Set `FRIDAY_LOCAL_EXEC=0` to remove this tool.

Use **`friday chat --trust`** for a fully trusted chat or **`friday run --trust "Run the tests"`** for one task. This skips every confirmation, including shell commands. It expires on exit. Only use it with a trusted model, project and inputs. Read the [review policy and limits](docs/cli.md#when-friday-asks) before automating changes.

### Follow a task in the terminal

```text
❯ Show the working tree status
✦ Thinking…
  │ Checking the working tree.
↳ Tool  sandbox.exec("git status -sb")
↳ Result  exit=0
  │ ## main
  │ ?? notes.txt
✦ Thinking…
● Friday  On main. One untracked file, notes.txt.
```

When your provider sends `reasoning_content` or `reasoning`, its text appears in purple as it arrives. Otherwise the activity label stays visible. Each completed tool shows a separate result. Use `friday chat --verbose` to see more output. JSON and redirected output omit these previews.

Cyan marks tools and green introduces the reply. Approval prompts are yellow and errors are red. Set `NO_COLOR=1` for plain labels. See [terminal colors](docs/cli.md#terminal-colors) and [supported inspections](docs/cli.md#automatic-terminal-inspections).

### Choose where tools run

Start a fresh container locally or use a trusted OpenSSH alias. The SSH target needs Node.js and Docker. FridAI sends a temporary worker over the encrypted session. There is no separate Friday installation on that machine.

```sh
friday chat --docker
friday chat --ssh dev-server
```

Save a destination once. Adding a name works offline. Selecting it changes the default for both CLI aliases.

```sh
friday body add build --ssh dev-server
friday body use build
friday body list
friday chat
friday body use local
```

The model stays on the Brain side of the protocol. Each managed Docker or SSH session starts with an empty workspace and removes it on normal exit. Neither mode mounts your project. The same file review rules apply. Container shell access requires explicit opt-in. See the [command conventions](docs/commands.md) for selection, image pinning and SSH prerequisites. To reuse an existing worker, follow the [HTTP worker guide](docs/remote-body.md).

The SDK can [connect a custom Body](docs/body.md#connect-an-adapter) to the same runtime. Each operation carries a run scope and execution ID. A lost write response can be checked against a receipt before work resumes.

### Connect your own model

Friday can call an OpenAI-compatible Chat Completions endpoint. You supply the gateway, key and model ID. The SDK grants no tools by default. This example only sends text.

After [building from source](#verify-the-offline-core), run this ES module from the workspace root with the three environment variables set. This sends the prompt to your gateway and may incur charges.

```js
import { createFriday } from '@friday/agent'

const friday = createFriday({
  baseURL: process.env.FRIDAY_BASE_URL,
  apiKey: process.env.FRIDAY_API_KEY,
  model: process.env.FRIDAY_MODEL,
})

const result = await friday.run('Explain what a write-ahead log protects against.')
console.log(result.status, result.output)
```

Use the API root including any version prefix. Friday appends `/chat/completions`. See the [connection guide](docs/compatible.md) for the runnable `pnpm example:compatible` command, streaming, approvals and gateway options.

### Verify the offline core

Use Node.js 22.23.2 and pnpm 11.20.0. From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
pnpm demo
```

The demo pauses before a write, expires the first worker's lease, and resumes on a second worker. Look for `Mock tests passed. Workspace revision 1`. Once dependencies are installed, these commands need no credentials or external services.

### Run a scripted test

After `pnpm build`, save this example as an ES module in the repository root.

```js
import { createTestFriday, scriptedModel } from '@friday/testkit'

const friday = createTestFriday({
  grants: ['fs.read'],
  files: { VERSION: '1.0.1' },
  model: scriptedModel([
    { expect: { tools: ['fs.read'] }, tool: { name: 'fs.read', args: { path: 'VERSION' } } },
    { chunks: ['Version ', '1.0.1'] },
  ]),
})

friday.subscribe(({ seq, fact }) => console.log(seq, fact.name))
const result = friday.run('Read VERSION')
console.log(result.history[0].result, result.output)
```

The mock supplies both the tool request and the final text. Friday checks the grant, reads the virtual file, and records the observation. The model never contacts a provider. The SDK runs synchronously and returns at approval, pause, reconciliation, or a terminal state.

## Why Friday?

A coding agent applies a patch. The worker crashes before it can record the result. A new worker picks up the task. **Should it apply the patch again?**

The log alone cannot tell us whether the patch reached the file. Friday keeps the approved patch, the execution attempt, and the observed result as separate facts. The next worker can check the workspace before deciding what to do.

Friday is for developers embedding coding agents in a CLI, an IDE, a CI job, or a hosted service. You bring the interface. Friday's job is to track what the agent proposed, what the user authorized, and what the tools actually did.

## One run, two workers

This recovery scenario follows a small bug fix through a worker failure. All files, workers, and model responses in this scenario are simulated.

```mermaid
sequenceDiagram
    actor User
    participant A as Worker A
    participant Log as Run log
    participant B as Worker B
    participant Files as Workspace

    User->>A: Fix the failing test
    A->>Files: Read the source file
    A->>Log: Record the proposed patch
    A-->>User: Request approval for this diff
    User->>A: Approve
    A->>Log: Commit approval and write intent
    A->>Files: Apply the patch
    Note over A,Log: Worker A stops before recording the result
    B->>Log: Acquire a new lease and restore the run
    B->>Files: Check the file against the approved patch
    alt Patch is present
        B->>Log: Record the verified outcome
        B->>Files: Run the simulated tests
        B-->>User: Report the test result
    else Outcome is still unclear
        B->>Log: Mark the write for reconciliation
        B-->>User: Request a decision before retrying
    end
```

**Replay** reconstructs the run from recorded events without calling a model or a tool. **Recovery** resumes unfinished work after checking current permissions and resolving any uncertain writes. Keeping these paths separate makes it possible to investigate a failure without repeating it.

## How Friday fits together

| Component | Question it answers |
| --- | --- |
| **Provider** | How do prompts, tool observations and streaming replies cross the model boundary? |
| **Harness** | What context does the model need, and what action does it propose? |
| **Kernel** | Is that action allowed in the current state, with this approval and budget? |
| **Runtime** | Has the decision been recorded, and which worker may act on it? |
| **Body** | What happened when the tool ran in the assigned workspace? |
| **TestKit** | Can we reproduce the same failure offline, on demand? |

The [architecture guide](docs/architecture.md) covers the ten TypeScript packages, their dependency rules, and the protocol between them.

### Configure once, run on different workers

The same core is intended to support a personal deployment and a multi-tenant cluster. Three rules guide that design.

- **Pin versions per run.** Publish a Skill or Model Context Protocol (MCP) server definition once. Each run records the versions it selected. A replacement worker must use those versions or stop.
- **Recheck authority before acting.** A shared tool definition grants no access to another user's credentials. Revoking a grant takes effect even if the run started earlier.
- **Keep the workspace independent of the worker.** A replacement worker restores the working copy and checks pending operations before continuing. Temporary files and environment variables belong to one run.

## First milestone

Phase 1 provides an **offline Node.js SDK**. The goal is to make a complete run reproducible on a laptop without model credentials, network access, or a container runtime.

| Included in the offline core | Outside the offline core |
| --- | --- |
| Scripted model responses and a virtual clock | [OpenAI-compatible adapter in Phase 2](docs/compatible.md) |
| Skill loading and simulated MCP discovery and calls | Remote MCP connections and authentication |
| In-memory event log, snapshots, and two simulated workers | Durable storage and multi-machine scheduling |
| Scoped virtual files and environment variables | [Docker workspaces and approved commands in Phase 3](docs/remote-body.md) |

The [acceptance plan](docs/testing.md) defines the failure cases for each milestone. The unit suite must reach **100% lines, branches, functions, and statements per executable file**, including TestKit. Separate suites check replay, tenant isolation, and worker recovery.

## Contributing

Design reviews and reproducible failure cases are especially useful at this stage. A good first contribution is to find a case where two workers could disagree about whether a tool ran.

1. [Open an issue](https://github.com/yamiyang/friday/issues/new) with the initial state, the ordered events, and the outcome you expect.
2. Identify the rule that should prevent a duplicate action, a lost result, or an unauthorized read.
3. For implementation changes, follow the [test-first workflow](docs/development.md). Include the failing test and the result after the fix.

Use synthetic data in examples. Keep credentials, private source code, and production logs out of issues and pull requests.

## License

The open-source license is still under discussion. This repository does not yet include a license.
