# Phase 1 verification

[Handbook](README.md) / Verification

## Reproduce the checks

| Command | Purpose |
| --- | --- |
| `node scripts/controls.mjs` | Confirm rejection of empty tests, a missed branch, an unimported module, and an omitted coverage record. Verify a complete positive control |
| `pnpm test` | Build six workspace packages, type-check tests, run the per-file unit gate, then run independent checks |
| `pnpm unit` | Run only unit tests and compare the V8 counters to an independent source inventory |
| `pnpm checks` | Run acceptance, isolation, replay, architecture, and seeded property checks without collecting coverage |
| `pnpm mutate` | Run a clean baseline and one isolated Vitest process per kernel mutation |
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

## Interpretation

The mutation script targets conditional guards, state preconditions, and selected binary operators in the kernel. It fails on any survivor in this set. This is a focused mutation score, not an exhaustive measure of correctness. The coverage inventory includes TestKit and in-memory adapters. It excludes test files, examples, CI scripts, and erased type declarations.

The mock server catalog exercises tool discovery and scripted responses only. The Skill parser accepts a minimal front matter format with name and description in that order. The virtual clock advances explicitly. Worker handoff replaces the coordinator inside one process. Virtual files, scopes, permission checks, and event replay do not establish OS isolation, real crash durability, real model quality, or network interoperability.
