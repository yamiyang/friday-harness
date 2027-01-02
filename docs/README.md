# Friday engineering handbook

These documents cover the V3.1 SDK, the V2 design and the engineering requirements for the offline core, the Phase 2 model adapter and Phase 3 Docker execution. The [verification record](verification.md) lists the offline core checks and their limitations. See [ADR 001](decisions/001-recovery.md) for the recovery and authorization boundaries. [ADR 002](decisions/002-compatible-provider.md) explains streaming and tool correlation. [ADR 003](decisions/003-cli-sessions.md) describes session lifetime and approval authority. [ADR 004](decisions/004-body.md) records the Body execution contract. [ADR 005](decisions/005-remote.md) defines worker identity, lifetime and recovery. [ADR 006](decisions/006-managed.md) describes Docker and SSH lifecycles. [ADR 007](decisions/007-local.md) defines personal project execution. [ADR 008](decisions/008-review.md) covers automatic review and full trust. [ADR 009](decisions/009-composition.md) defines the authority and lifetime of SDK plugins. [ADR 010](decisions/010-a2a.md) covers A2A and consent by a Body owner. [ADR 011](decisions/011-scheduling-budgets.md) defines the turn priority queue and proactive budgets.

| If you are working on | Start with | What to check |
| --- | --- | --- |
| Embedding the runtime | [Node.js SDK](sdk.md) | Model injection, dynamic context, scoped tools and plugin lifecycle |
| Command design and selection | [CLI conventions](commands.md) | Options, resource names, saved defaults, Docker and SSH |
| Public website | [Website guide](website.md) | Preview, verify and deploy the static site |
| Terminal usage | [CLI guide](cli.md) | Setup, automation, multi-turn chat and explicit approvals |
| Local projects | [LocalBody](local-body.md) | Persistent writes, host permissions, command approval and upgrade behavior |
| Remote execution | [Docker worker](remote-body.md) | Private connectivity, session binding, limits and receipt recovery |
| Execution adapters | [Body Protocol](body.md) | Capabilities, streaming, cancellation and receipts |
| Model integration | [Connection guide](compatible.md) | Endpoint, authentication, streaming and tool authority |
| Agent to agent messages | [A2A protocol](a2a.md) | Peer identity, task rules, transports and conformance |
| A run, tool, or worker | [Architecture](architecture.md) | Ownership, state transitions, and recovery |
| A change to the repository | [Development standards](development.md) | Dependency rules, test-first workflow, and review |
| A test or a release | [Testing and acceptance](testing.md) | Coverage scope, negative controls, and end-to-end outcomes |

## Maintaining the handbook

Keep documentation, examples, and code comments in English. Describe a proposed capability as a target until a test demonstrates it. Update the relevant document in the same change as the behavior it governs.

When a change affects tenant access, durable events, plugin authority, or recovery, record its rationale, alternatives, compatibility impact, and migration plan in a decision record under `docs/decisions/`. Link the record here when it is added.
