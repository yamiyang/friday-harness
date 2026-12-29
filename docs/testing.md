# Testing and acceptance

[Handbook](README.md) / Testing and acceptance

The tests must establish two separate claims. The unit suite exercises every measured code path under the coverage policy. Independent suites check that the assembled system preserves its contracts under failures. Neither claim establishes the quality of a real model or the security of an operating-system sandbox.

## 1. Unit coverage contract

Run Vitest with V8 coverage from a clean output directory. The unit job selects only `tests/unit/**/*.test.ts`. It must discover all executable TypeScript files under `packages/*/src/` even when no test imports them. This includes adapters and TestKit.

| Metric | Required per executable file |
| --- | ---: |
| Statements | 100% |
| Branches | 100% |
| Functions | 100% |
| Lines | 100% |

Compare covered and total counters directly. A rounded percentage is insufficient. Independently enumerate sources and reconcile them against the JSON report. Exclude only files that emit no executable code, and check their contracts with strict compilation and negative type tests.

The job must fail on an empty suite, zero executable sources, a missing report, an absent file, a skipped or focused test, or a coverage suppression directive. Never merge non-unit reports into the unit gate.

### Prove the gate before accepting production code

Run each control in an isolated fixture. Use the same configuration as the unit job.

| Fixture | Required outcome |
| --- | --- |
| No unit tests | Fail |
| A one-line conditional with one missed outcome | Fail even if line coverage is 100% |
| An executable module with no imports from tests | Fail and name the module |
| A valid report with one source omitted | Fail the inventory comparison |
| All budget outcomes exercised and no missing sources | Pass |

## 2. Offline test environment

The offline SDK uses a scripted mock. It validates each request against expected messages, tool visibility, order, and call correlation. A mismatch, an exhausted script, or an unused response fails the test. No fallback is allowed.

The async SDK uses an injected transport with synthetic JSON and SSE responses. Stub global fetch when testing the default transport. Check the request path, headers, serialized model, tool schemas and follow-up messages. Require exact approval, single execution, no credentials in events, and replay without network activity. The opt-in provider example must never run in CI.

CLI tests use synthetic environment variables, mock filesystems and terminal input. Exercise automatic file edits, denial of unattended sensitive actions, EOF, explicit trust, literal flags after `--` and disabled tools. Separate basic inspections from compound shell commands. Check that the CLI displays progress before the next stream read and committed results before the next model request. Verify clipping, credential masking, color and plain text modes, and that redirected output and JSON exclude progress and previews. Verify that each approval covers a single action and that fresh local sessions retain project files while dropping chat history. Use temporary directories for local file and command tests. CI verifies both workspace aliases and installs the bundled tarball into an isolated temporary prefix without network access. The package check compares help text, profile reuse and local diagnostics for both commands. It preloads a synthetic provider into the installed executable, edits a real fixture and checks sensitive write denial, trusted terminal output and protected paths.

Exercise text chunks, malformed calls, rate limits, interrupted streams, timeouts, late responses, and token accounting. Advance a virtual clock instead of sleeping. Preserve script position across simulated worker replacement. Use fixed token estimates for context tests.

Install dependencies before starting the isolated test phase. Run that phase without outbound networking or provider credentials. Verify that source dependencies and test entry points cannot load a real model SDK.

## 3. Independent suites

| Suite | Evidence required |
| --- | --- |
| Types and architecture | Invalid message variants fail compilation. Imports obey package boundaries. The kernel cannot access I/O |
| Contracts | Storage and tool adapters obey the same scope, error, and idempotency rules |
| Properties | Terminal states never reopen. Budgets stay bounded. Replaying any valid snapshot plus its log suffix equals full replay |
| Isolation | Reuse identical resource IDs in different tenants. Deny foreign reads, approvals, subscriptions, restores, and tool calls |
| Recovery | Reject stale leases, duplicate deliveries, incompatible snapshots, and unverified writes |
| Mutation | Target at least 95% for the kernel. No surviving mutation may bypass authorization, permit duplicate writes, or exceed a budget |

Retain random seeds and minimal counterexamples for property failures. Record the mutation report separately from unit coverage. A surviving critical mutation blocks release even when the aggregate score reaches the target.

## 4. Phase 1 acceptance scenario

1. Register Skill version 1 and an MCP tool once. Start two workers with independent caches and shared in-memory adapters.
2. Start a run as tenant A. Read a virtual file and propose a patch. Check that the file is unchanged while approval is pending.
3. Publish Skill version 2, discard worker A, and advance virtual time past its lease. Reconstruct worker B from serialized data. The existing run retains version 1. A new run selects version 2.
4. Attempt to inspect, approve, and resume the first run as tenant B. Each operation must fail without leaking the run contents.
5. Approve with the original authorized identity. Apply the patch once and run the simulated tests. Verify the final message, usage, and workspace revision.
6. Rebuild from the full event log and from a checkpoint plus the remaining events. Both projections must match live state. Replay must add zero model requests, tool calls, and outbox entries.

Repeat with three faults. Revoke permission before approval and require zero writes. Lose the result of a non-idempotent write and require reconciliation. Revive the old worker and verify it cannot commit with its expired lease.

## 5. Delivery checkpoints

| Stage | Minimum evidence |
| --- | --- |
| F0 | Negative coverage controls and the first budget boundary test |
| F1 | Versioned protocol, immutable inputs, legal transitions, terminal state protection |
| F2 | Atomic event and effect commit, scripted text response, command deduplication, replay |
| F3 | Tool authorization, scoped approvals, pause, resume, cancellation, budget settlement |
| F4 | Plugin rollback, deterministic context, Skill loading, namespaced MCP discovery and invocation |
| F5 | Immutable manifests, tenant boundaries, isolated mock files and environment variables |
| F6 | Worker replacement, replay equivalence, stale lease rejection, uncertain write recovery |

Report these checkpoints as complete only after the corresponding tests have run. A simulated cluster does not demonstrate cross-machine durability, production capacity, or physical isolation.

## 6. Docker acceptance

After `pnpm build`, prepare the pinned image and export its local ID as `FRIDAY_BODY_IMAGE` following the [worker guide](remote-body.md). On a dedicated Linux Docker host, run `node tests/docker.mjs`. Keep ports 17781 and 17782 free. Do not supply model credentials. CI runs the same check against the extracted tarball in a network namespace with only loopback enabled. The Docker daemon pulls the pinned image before the test.

Assert separate worker identities, rejected foreign credentials and scope, private files, no host environment or Docker socket, non-root execution, dropped capabilities, read-only root and no external interface. Redeliver an append request, require one effect, cancel a running command and check container removal. The model is always mocked. This covers a local network hop and two real containers. It does not exercise an SSH connection, a remote fleet, durable recovery or resistance to kernel exploits.
