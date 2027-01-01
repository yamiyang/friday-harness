# Friday Harness architecture

[Handbook](README.md) / Architecture

**V3.1 SDK · V2 execution core · Local, Docker, SSH and HTTP Body execution**

Friday separates model decisions from the authority to execute them. A strategy may propose an action. The kernel decides whether to admit it. Only an execution adapter may touch the target environment.

The offline SDK simulates the following task. A user asks Friday to fix a file. One worker reads the file and requests approval for a patch. A second worker resumes the run, applies the approved change once, and reports the simulated test result. An auditor can reconstruct that run without calling any model or tool.

## 1. Component boundaries

The [V3.1 SDK](sdk.md) accepts direct model, context and tool providers. A trusted plugin can group context and tool providers behind a setup and disposal contract. Both paths feed the same manifest and run coordinator. The host owns the selected model, permissions and services. [ADR 009](decisions/009-composition.md) describes this boundary.

```mermaid
flowchart TD
    Client[CLI or SDK caller] --> Runtime[Run coordinator]
    Runtime --> Resolver[Resource resolver]
    Resolver --> Registry[(Versioned resources)]
    Runtime --> Harness[Strategy and context compiler]
    Harness -->|Proposed action| Kernel[Pure decision and event functions]
    Runtime -->|Control command| Kernel
    Kernel -->|Events and effects| Runtime
    Runtime -->|Atomic commit| Store[(Event log, receipts and outbox)]
    Store -->|Committed work| Dispatcher[Effect dispatcher]
    Dispatcher -->|Model request| Model[Scripted model or compatible provider]
    Dispatcher -->|Authorized tool call| Body[Body adapter]
    Model -->|Response| Runtime
    Body -->|Observation| Runtime
    Store -->|Read only| Replay[Replay projection]
```

The control plane owns resource versions, identity, and worker assignment. The runtime owns the progress of one run. The Body owns the working copy and execution environment. Phase 1 represents all three in a single process using distinct interfaces.

| Workspace package | Responsibility | Allowed internal dependencies |
| --- | --- | --- |
| `@friday/protocol` | Versioned data contracts, validation, identifiers, and errors | None |
| `@friday/kernel` | State transitions, admission rules, budget reservations, and approval binding | protocol |
| `@friday/harness` | Strategy, context assembly, plugin lifecycle, skill activation, and manifest resolution | protocol, kernel |
| `@friday/runtime` | Run coordination, effect dispatch, snapshots, recovery, and adapter interfaces | protocol, kernel, harness |
| `@friday/memory` | In-memory implementations of the log, outbox, registry, leases and snapshots | protocol, runtime types only |
| `@friday/testkit` | Test fixtures, scripted model, MockBody, virtual clock and worker simulation | All five packages above |
| `@friday/provider-compatible` | HTTP requests, streaming decoder and tool correlation | protocol |
| `@friday/agent` | Async single-run and session composition | protocol, harness, runtime, memory, provider-compatible, body |
| `@friday/body` | Local project files, host terminal commands, SSH channel, HTTP worker, receipt ledger and Docker driver | protocol, Node built-ins |
| `@friday/a2a` | A2A 1.0 data model, tasks, JSON-RPC, client and HTTP mapping | None |
| `@friday/cli` | Configuration, worker lifetime, terminal I/O, prompts and output formatting | agent, body, protocol |

The CLI delegates conversation state to the [session SDK](cli.md#session-api). The SDK reuses the selected workspace within a session and creates a fresh run per turn. The [review decision](decisions/008-review.md) defines how the CLI evaluates file and terminal requests. Provider progress is transient. The SDK emits [tool results](compatible.md#approvals-and-events) from committed journal observations. A display observer cannot authorize an action or cause an extra dispatch by failing.

The [async SDK](compatible.md) and synchronous TestKit share dispatch, approval, replay and budget logic. Only the compatible provider may issue model HTTP requests. It converts one wire response into model events. The runtime settles a decision once and ignores late responses after cancellation. The [decision record](decisions/002-compatible-provider.md) describes the optional provider call ID.

The [Body Protocol](body.md) lets an SDK caller bind one adapter per run or session. The [decision record](decisions/004-body.md) covers receipt correlation and backward compatibility. The CLI defaults to [LocalBody](local-body.md) for trusted personal projects. [ADR 007](decisions/007-local.md) describes how explicit grants and tenant scopes protect SDK users. The [Docker worker](remote-body.md) provides opt-in remote execution. [ADR 005](decisions/005-remote.md) describes the session boundary and its limits. [ADR 006](decisions/006-managed.md) adds automatic workspace lifetime management and SSH deployment.

## 2. Identity and resource selection

A trusted caller supplies a tenant, workspace, and principal. The runtime binds these to its ports. The model cannot choose or override the identity. A session holds a conversation. A run owns one task. A step represents one model decision. A call represents one logical operation and may have several attempts.

At admission, the resolver combines platform defaults with explicitly permitted tenant and workspace overrides. A shared registry lets multiple workers discover the same published Skill or MCP definition. Only authorized resources enter the run manifest.

The immutable manifest records exact versions and content digests for the agent definition, strategy, prompt template, tool schemas, Skills, MCP declarations, and runtime profile. If a deployment uses credentials, the manifest may contain credential references only. The offline SDK needs none. Workers may cache authorized immutable content. They must reject missing versions or digest mismatches instead of silently selecting a replacement.

**Version pinning does not freeze authority.** Recheck live access at approval, dispatch, recovery, and data access. A revoked grant takes precedence over the manifest. If a remote tool's schema changes, stop and validate the new contract before use.

## 3. Decisions, facts, and execution

| Record | Meaning | Example |
| --- | --- | --- |
| Command | A request that may be rejected | Approve this exact patch at revision 12 |
| Event | An accepted fact in an ordered run log | Patch approval recorded |
| Effect | Committed work awaiting execution | Apply the patch with a stable operation key |
| Observation | A result correlated to a call and attempt | Patch applied to workspace revision 8 |
| Projection | A view derived from facts | Current state, conversation, usage, or audit history |

The kernel exposes two pure operations. `decide(state, command, intent)` returns events and proposed effects. `evolve(state, event)` returns the next state. Control commands bypass model reasoning. Time, identifiers, and external observations enter as explicit inputs.

1. Authenticate the caller and validate the command. Deduplicate by tenant, workspace, run, and command ID. A matching retry receives the original receipt. Reuse with a different principal or payload is rejected.
2. Restore the state from a compatible snapshot and subsequent events. Check the expected revision and the current worker lease. Reserve token and step budgets before scheduling a model call.
3. Commit events, the command receipt, and pending effects together. A stale revision, stale lease generation, or failed commit leaves all three unchanged.
4. Claim a committed effect. Recheck authorization, run state, and the lease generation. Record the attempt as started before invoking the port.
5. Correlate the response to the active call and attempt. Commit the result and completion marker together. Settle usage once. A duplicate or stale result cannot advance the run.

Persist settled model responses, tool outcomes, and usage. Stream partial text and transient progress separately. Each durable event carries a schema version, scope, run ID, event ID, sequence number, cause ID, and logical time. No secrets belong in the event log.

## 4. State and control

A run has one status. While running it also has a phase such as `preparing`, `awaiting_model`, `awaiting_approval`, or `awaiting_tool`. Phase 1 permits one in-flight operation per run. Independent runs may progress concurrently.

| Current condition | Input | Required behavior |
| --- | --- | --- |
| Queued | Worker acquires lease | Enter running and prepare the pinned resources |
| Running | Protected tool requested | Bind approval to scope, call ID, tool version, and exact arguments |
| Awaiting approval | Denial or changed arguments | Do not dispatch. Record the denial or require fresh approval |
| Running | Pause | Reach a safe boundary and keep the pending result and continuation |
| Paused | Resume | Revalidate authority and continue at the saved boundary |
| Active | Cancel | Stop new dispatch, signal in-flight work, and account for pending writes |
| Write outcome unknown | Lost or untrusted reply | Look up the receipt once, then report the result or `OUTCOME_UNKNOWN` to the model. Never dispatch it again |
| Write outcome unknown | Recovery or cancellation | Enter `needs_reconciliation` until the outcome is verified |
| Completed, failed, or cancelled | Late response | Preserve the terminal state and emit no new effect |

## 5. Recovery and replay

**Replay** folds recorded events through `evolve`. It cannot ask a strategy to decide again, send a request, or append to the outbox. A snapshot contains its schema version, run identity, manifest digest, and last sequence number. Reject incompatible snapshots and rebuild from a valid log.

**Recovery** acquires a higher lease generation, restores state, and inspects outstanding work. A stale worker cannot commit new events. Fencing cannot retract a request that already reached an external service.

| Last reliable evidence | Recovery action |
| --- | --- |
| Pending, no attempt started | Claim and dispatch after fresh checks |
| Started, no result, read-only | Retry within the configured attempt budget |
| Started, no result, downstream enforces idempotency | Retry with the same logical operation key |
| Started, no result, non-idempotent write | Verify external state or request reconciliation. Never retry blindly |
| Result recorded | Continue without executing that call again |

For example, if a worker disappears immediately after writing a patch, its replacement checks the working copy against the intended result. A missing receipt alone cannot establish that the write failed.

## 6. Harness and execution boundaries

- **Strategy and plugins.** Ship trusted plugins only. Validate versions and dependency order, reject cycles, and dispose in reverse order on setup failure. Public SDK plugins contribute context providers and scoped tool handlers. The offline harness has a separate strategy fixture. Only the kernel may authorize effects.
- **Context.** Stabilize the prompt prefix and sort tools by ID. Record fragment origins, estimated cost, and trimming decisions. Preserve tool requests with their results. Fail explicitly if required content exceeds the budget.
- **Skills.** Discover metadata first, load instructions on activation, and fetch references on demand. Scripts go through the tool policy. A Skill cannot grant itself permissions.
- **MCP.** Mock tool discovery and invocation. Namespace tools by server and isolate credentials and stateful connections by identity. Shared configuration never implies shared access.
- **Sandbox.** LocalBody operates on the trusted project and offers no OS sandbox. TestKit gives each run its own simulated working copy, temporary files and allowlisted environment. Do not inherit host variables. Only approved outputs may enter a workspace snapshot. Simulated isolation provides no operating-system security guarantee. Phase 3 adds a separate ephemeral container per remote worker session. A real container still shares the host kernel.

## 7. Deployment boundary

A future standalone deployment can bind a default tenant and local adapters. A cluster can use a shared resource store, durable log, independent workers, and disposable execution environments. Both must preserve the same protocol and authorization rules.

Phase 1 excludes a UI, HTTP server, real models, real MCP transports, shell commands, containers, external databases, and networked scheduling. The [acceptance suite](testing.md) verifies the semantics that future adapters must preserve.

## Independent Agent sessions

A host can construct multiple Friday sessions against one model provider. Each session snapshots its own identity, private notes, granted skill instructions, scope, Body and grants. A supplied identity replaces the built-in coding identity in the system message. Empty identity fields remain unspecified. Static prompt options are captured at session creation. Hosts can refresh an authorized memory index before each inference through a context provider. A prompt grants no tool access. The CLI and desktop hosts use the same `needsReview` policy exported by `@friday/body` when reviewing actions.
