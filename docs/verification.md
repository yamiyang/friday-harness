# Friday verification

[Handbook](README.md) / Verification

## Harness and personal runtime

The local run passed 982 mock-backed unit tests across 44 executable source files. Statements, branches, functions and lines reached 100%. Twelve independent checks passed. Provider regressions cover explicit HTTP rejection, the shared retry cap, cancellation and ambiguous failures. Both SDK and CLI archives passed offline installation checks. These checks do not certify A2A interoperability.

## Reproduce the checks

| Command | Purpose |
| --- | --- |
| `node scripts/controls.mjs` | Confirm rejection of empty tests, a missed branch, an unimported module, and an omitted coverage record. Verify a complete positive control |
| `pnpm test` | Build eleven workspace packages, type-check tests, run the per-file unit gate, then run independent checks |
| `pnpm unit` | Run only unit tests and compare the V8 counters to an independent source inventory |
| `pnpm checks` | Run acceptance, isolation, replay, architecture, and seeded property checks without collecting coverage |
| `pnpm mutate` | Run a full baseline, then try direct kernel assertions for each mutation and run the full suite on any survivors |
| `pnpm pack:sdk` | Install the standalone SDK offline, compile an external TypeScript project and exercise both provider paths |
| `pnpm pack:cli` | Bundle the `fridai` archive and verify both installed commands offline in a temporary home |
| `pnpm demo` | Run the compiled offline SDK through an approval and worker handoff |

Use the pinned toolchain from the [quick start](../README.md#quick-start). The CI workflow installs dependencies first, then starts verification inside a separate Linux network namespace with a clean environment.

## Test-first implementation record

Each row summarizes an observed failing expectation and the behavior added to satisfy it. The unit count is cumulative at that checkpoint. The history contains green implementation commits. Intermediate failing edits were exercised locally.

| Stage | Initial failure | Implemented behavior | Unit tests |
| --- | --- | --- | ---: |
| F0 | A request at the budget limit was admitted | Reject equal and over-limit requests | 3 |
| F1 | A start command did not reserve a model call | Pure transitions, scope validation and terminal guards | 7 |
| F2 | A failed commit could not be distinguished from a started run | Atomic receipts, outbox and scripted responses | 14 |
| F3 | A write had no approval state | Bind arguments, control dispatch and isolate mock files | 25 |
| F4 and F5 | Tool discovery, lazy loading, and scoped resource selection were missing | Stable prompts, plugin rollback, Skill and MCP visibility, pinned versions | 36 |
| F6 | A second worker could acquire a live lease and replay ignored snapshot identity | Fence workers, validate checkpoints and reconcile missing write receipts | 42 |
| Hardening | Revocation during a claim, malformed replies, stale access and cancellation after an uncertain write exposed gaps | Recheck authority, reject malformed inputs, filter the next prompt and assert the absence of further effects | 61 |

The first kernel mutation run exposed three missed boundaries despite 100% unit coverage. The suite now tests exact budget exhaustion, zero usage, and exact reservation settlement. A later mutation showed that a second cancellation could hide an erroneously scheduled model call. A direct kernel test now asserts that the pending effect is empty immediately after reconciliation.

## Phase 2 test-first checkpoints

These counts include the Phase 1 baseline. Only the unit suite supplies coverage.

| First failing expectation | Behavior verified after the change | Unit tests |
| --- | --- | ---: |
| Delayed model replies never settled | Await, cancel, bound retries and share runtime checks | 65 |
| No wire request or normalized result | Validate configuration, send JSON and map transport failures | 91 |
| Fragmented text never completed | Reassemble UTF-8 SSE records and reject missing termination | 102 |
| The provider could not return a correlated action | Translate schemas, assemble fragments and round-trip call IDs | 115 |
| The SDK returned no run result or approval | Compose per-instance Mock Body and replay the completed task | 120 |
| A rejected nested approval could still write | Guard reentry, freeze shared policies and reject unsafe wire values | 134 |
| A late reply or array-like object could be accepted | Recheck abort signals and enforce arrays while allowing empty tool lists on text | 138 |

The independent checks include a streamed virtual write with exact approval and an interrupted stream that never reaches the Body. A separate local loopback exercise used a synthetic gateway, Node fetch and the compiled example for JSON and SSE. It did not use vendor credentials or measure model quality.

## CLI and session checkpoints

| First failing expectation | Behavior verified after the change | Unit tests |
| --- | --- | ---: |
| Overlapping turns succeeded and prior roles were lost | Bound chat history, reject concurrent sends and retain approved virtual data | 142 |
| Help, profiles, probing and approval returned no observable result | Parse commands, isolate configuration, stream output and guard approvals | 187 |
| The terminal entry point never opened the profile or handled EOF | Verify exclusive creation, terminal checks and exit codes | 195 |
| Hidden display controls and incomplete profiles reached unsafe paths | Escape action details, reject placeholders and keep JSON errors structured | 200 |
| An empty base run ID became a valid derived ID | Validate first and check separate approvals for sequential writes | 202 |
| A review EOF reopened the prompt and traces lacked timing | End the session safely, show escaped read paths and report elapsed time | 205 |
| The CLI exposed only `friday` and the original tarball identified a private workspace | Bundle `fridai`, preserve the `friday` alias and verify shared configuration | 206 |

A separate pseudo-terminal exercise used a temporary home and a local synthetic HTTP gateway. It checked the compiled binary, private profile creation, a probe, JSON mode, streaming chat, write confirmation, read-back, denial and exit. No vendor credentials were used.

## Body protocol checkpoints

| First failing expectation | Behavior verified after the change | Unit tests |
| --- | --- | ---: |
| Duplicate requests and foreign sessions were accepted | Bind the virtual workspace and retain per-execution receipts | 210 |
| Tool execution used the legacy callback and lost progress | Await correlated results, cancel blocked work and reconcile uncertain writes | 228 |
| Injected adapters were ignored or retained access after revocation | Intersect capability names, host definitions and grants at admission and dispatch | 243 |
| Newly initialized profiles used the previous field | Emit `body`, accept legacy profiles and reject ambiguous declarations | 248 |
| System instructions were missing from model requests | Compose trusted instructions, account for context and update visible tools | 251 |
| Replaced adapters could settle work and early cancellation could strand a write | Fence receipt and stream identity and prove non-dispatch on cancellation | 254 |

The independent JSON boundary test verifies duplicate delivery and recovery after a lost response. It uses an in-process fixture and provides no evidence of network or operating-system isolation.

## Phase 3 test-first checkpoints

| Failing behavior | Verified behavior | Unit tests |
| --- | --- | ---: |
| No image validation, execution or cleanup | Enforce immutable image IDs, constrained Docker arguments, safe file parameters and teardown | 272 |
| No scoped dispatch or duplicate receipts | Authorize a session, pin its worker and fence cancellations | 292 |
| The client could not discover capabilities or validate remote responses | Check the endpoint, poll one execution and validate receipt correlation | 314 |
| No loopback service could start or reject malformed traffic | Bound input, restrict the listener and remove containers on failed startup | 331 |
| Worker and remote chat commands returned usage errors | Separate model and worker credentials, preserve review and stop on signals | 341 |
| A new attempt could repeat a write and a lost result ended chat | Deny later write attempts, reject malformed metadata and recover via `/reconcile` | 344 |

The [remote acceptance test](../tests/checks/remote.test.ts) simulates a duplicated delivery and lost reply. The [Linux Docker check](../tests/docker.mjs) starts two packaged workers, uses a mocked model, and checks isolation, receipt replay, cancellation and removal. Neither contributes to the unit counters.

## Managed Body and global CLI checkpoints

| First observed failure | Green behavior |
| --- | --- |
| Resource management returned usage errors | Validate commands, help and selectors from one registry |
| The terminal could not save the selected target | Write a private registry by rename independently of the model profile |
| Local Docker was unavailable and target selection was ignored | Resolve selected and temporary targets, start one scoped workspace and close on errors |
| No stream handler or SSH channel existed | Bound and correlate frames, deploy the matching worker and close on EOF |
| The package lacked the SSH worker file | Ship the worker bundle and verify saved selections across installed aliases |
| A destination appeared in a provider request and failed cleanup emitted two JSON values | Keep SSH identity in the terminal and defer machine output until shutdown |

The managed Docker and SSH checkpoint measured 427 tests across 18 executable source files. [Managed acceptance](../tests/managed.mjs) runs separately with live Docker and OpenSSH and an isolated loopback mock model. [The fixture](../tests/managed-linux.sh) provisions disposable SSH keys and a private SSH daemon inside isolated mount and network namespaces. It keeps host key verification enabled. This verifies local SSH interoperability on Linux. No separate physical machine or model account participates.

## LocalBody checkpoints

| First observed failure | Verified behavior |
| --- | --- |
| The default target and SDK instance were virtual | Local CLI selection, named overrides, tool-free probes and a scoped SDK root |
| Approval produced no file | A temporary project retains the approved write across invocations |
| A directory swap redirected a staged write | Check parent and staging identities before publishing or removing a file |
| An option with a truthy string enabled execution | Require literal opt-in and independently filter command grants |
| A capable adapter advertised a host command without opt-in | Withhold the grant, require explicit approval and identify unsandboxed execution |
| An installed archive still contained test tools | Move the mock implementation and catalog into TestKit and inspect the tarball |

The alpha.5 unit gate measured 450 unit tests and 20 executable files. V8 recorded 1,588 statements, 1,154 branches, 323 functions and 1,369 lines with no misses. Twelve independent checks ran outside the coverage job. The [local tests](../tests/unit/local.test.ts) use temporary projects and a synthetic model. The [shell tests](../tests/unit/local-shell.test.ts) also simulate launch failure, cancellation, timeout and output overflow.

## CI distribution

The main push job uploads `fridai-cli` only after the offline package check, Docker and SSH acceptance tests and kernel mutation gate succeed. The separate manual workflow reads a passing main push for the selected commit and checks the artifact digest before attaching the original tarball and a SHA-256 file to a GitHub pre-release. Its write permission is isolated from compilation and tests. Pull requests do not publish packages.

## Interpretation

The mutation script targets conditional guards, state preconditions, and selected binary operators in the kernel. It fails on any survivor in this set. This is a focused mutation score, not an exhaustive measure of correctness. The coverage inventory includes TestKit and in-memory adapters. It excludes test files, examples, CI scripts, and erased type declarations.

The mock server catalog exercises tool discovery and scripted responses only. The Skill parser accepts a minimal front matter format with name and description in that order. The virtual clock advances explicitly. Worker handoff replaces the coordinator inside one process. Virtual files, scopes, permission checks, and event replay do not establish OS isolation, real crash durability, real model quality, or network interoperability.

## CLI review and terminal access

| Initial failure | Verified behavior |
| --- | --- |
| Ordinary edits stopped for approval and credential reads passed silently | Apply host review to both operations and show the path in verbose traces |
| A fresh local session omitted the terminal and rejected the trust flag | Offer the terminal, show exact shell commands and limit full trust to one invocation |
| Build and credential names escaped the first set of rules | Check nested paths, mixed case, file names and replacement content |

The alpha.6 unit gate ran 505 tests across 21 executable source files. All 1,607 statements, 1,181 branches, 326 functions and 1,386 lines were covered. Twelve independent checks ran separately. The package check installs into a temporary prefix and exercises a real file edit, command denial, trusted shell output, protected file access and an empty replacement. All model responses are synthetic.

## Terminal inspections and display

| Initial failure | Verified behavior |
| --- | --- |
| Routine inspections were denied without a TTY | Auto-review standalone inspections and check each next action independently |
| Raw status activated a test repository monitor and listings followed directory links | Use fixed scripts, protect Git inspection and reject symbolic links |
| Model activity, tool calls and text had indistinct output | Test color labels, plain terminals, partial answers, streamed chunks, suppressed reasoning fields and JSON |

The alpha.7 unit gate ran 587 tests across 23 executable files with full coverage of 1,657 statements, 1,251 branches, 335 functions and 1,427 lines. All 12 independent checks passed and the kernel mutation suite killed all 94 mutants. The installed package check uses a disposable Git repository and synthetic model responses for directory listings, working directory queries, status and compound command denial.

## Provider progress and tool results

| Initial failure | Verified behavior |
| --- | --- |
| Provider progress was discarded and the CLI displayed only the activity label | Observe the first display fragment before permitting the next stream read. Keep progress out of answers, subsequent requests and automation output |
| The SDK exposed no committed tool result callback | Publish each verified result once, including receipt recovery. Suppress denied, unverified, cancelled and revoked results |
| The terminal showed tool names without their observations | Display bounded file and command previews, preserve exit codes, separate write receipts and mask sensitive values |

The alpha.8 unit gate ran 635 tests across 23 executable files. It covered all 1,728 statements, 1,314 branches, 346 functions and 1,491 lines. All 12 independent checks passed, including streamed chat with real files in a temporary project. All 94 targeted kernel mutations were killed. A separate pseudo-terminal check used a synthetic SSE gateway, a real local Git status and an approved file write. No live model was used.

## V3.1 composition and plugin SDK

| Initial failure | Verified behavior |
| --- | --- |
| An injected model required gateway credentials | Both public factories accept a provider without an endpoint or key. Mixed configuration is rejected |
| Retrieved data was absent from the second inference | Rebuild the scoped context after every tool result. Admit bounded fragments and reject unauthorized instructions |
| A memory-only grant opened the project directory | Dispatch host tools alongside Body tools through the existing grant and approval checks |
| Changing a handler during approval or changing a Body before receipt verification altered the outcome | Bind handlers at registration and reject receipts from replacement identities |
| Plugins lacked ordered startup, rollback and deadlines | Test dependency order, cancellation, late setup, timeout, pending writes and reverse cleanup |
| The CLI archive lacked a library entry point | Compile and run the external [SDK consumer](../tests/sdk/consumer.mts) against a separately installed archive |

The local V3.1 gate ran 704 unit tests across 27 executable source files. All 1,996 statements, 1,536 branches, 398 functions and 1,715 lines were covered. All 12 independent checks passed. All 94 targeted kernel mutations were killed. Model adapters and transports were synthetic. Package verification and downstream application checks do not contribute to the unit coverage counters.

## Body grants

The shared workspace build passed 720 unit tests and 12 independent checks. All 28 executable sources reached 100% per file across 2,081 statements, 1,647 branches, 418 functions and 1,785 lines. Scripted models cover independent principals sharing a worker, private ownership, expiring loans, revoked approvals, receipt recovery, plugin isolation and explicit absence. The local CLI tests check automatic inspections, sensitive reviews, session cleanup and rejection of absolute or parent paths before approval.

## Recoverable tool failures

The regression suite covers synchronous adapters, plugins, Body failures, retry exhaustion and invalid fields. A synthetic compatible provider checks the tool call ID and chooses another action. Tests also verify redaction, terminal display, explicit no-effect write failures and uncertain write reconciliation. The local gate passed 734 unit tests and 12 independent checks with all 28 executable sources fully covered.

## Reasoning effort

The local suite passed 738 unit tests and 12 independent checks. Synthetic HTTP requests verify per-turn changes, unchanged messages and budgets, a single compatibility fallback for a rejected parameter, and no such fallback for an unrelated validation error.

## Compaction headroom

`tests/unit/compaction.test.ts` uses synthetic model replies. Across twelve background preparations with a large fixed prompt, history stays within 30 percent of its usable space. In a 24,000-unit context, 120 reads of 1,000 characters leave at least ten steps between compactions. For 48 reads of 5,000 characters, the foreground path starts at most three summaries. The tests also verify recall, the latest result and a completed answer following a mid-turn summary. These are regression cases, not a guarantee for arbitrary tool sizes or model latency.

## A2A conformance

On 1 January 2027, the unmodified official TCK at `5e6f37c` ran against `tests/tck-agent.mjs` over JSON-RPC. It reported 89 passed, 0 failed and 174 skipped. The MUST breakdown was 66 passed, 0 failed, 25 skipped, 17 untested and 7 requiring manual review. This does not certify all bindings or optional features.

The direct-message fixture now returns the requested text through the SDK's completed-task projection. The history probe uses the original client's protobuf field name. Unit tests exercise both request shapes and conflicting limits. The scripted TCK host disables duplicate lookup because its scenarios reuse IDs. The production store separately proves that resending an identical message retains one task, including for direct responses. The integrated Harness run covered 984 unit tests and 12 independent checks.

The reverse direction used the TCK Python SUT on loopback with a2a-sdk 1.4.1. `node tests/tck-client.mjs 19487` passed discovery, a text artifact, GetTask with zero history and an SSE task against that peer. The generated Python fixture queues a Task before its direct Message, which this SDK rejects with INVALID_AGENT_RESPONSE. The optional `--direct` probe passed after a local fixture change that omitted the initial Task for that case. This separate probe made no change to the official server conformance run.
