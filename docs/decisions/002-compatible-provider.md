# ADR 002 · Model transport and tool correlation

**Accepted for Phase 2** · [ADR 007](007-local.md) supersedes the earlier workspace default.

## Context

An async model may send partial output, delay a reply past cancellation, or propose a write. A provider also needs the original call ID with the next tool observation. Model I/O must preserve the offline kernel's authority and replay behavior.

## Decision

Use an asynchronous provider port and a shared dispatch path for both coordinators. The provider translates wire messages into transient deltas and a terminal result. The runtime commits only settled decisions. A tool still goes through grant checks, validation, approval and the outbox. The new SDK composes Mock Body from the memory package. TestKit retains its synchronous entry point.

An optional string `providerCallId` on an action binds the wire ID to its observation and participates in exact approval comparison. It cannot replace the kernel's operation key or attempt ID. The manifest captures provider, model, template and endpoint digest. Authentication stays in the transport boundary.

## Alternatives

Embedding HTTP in the kernel would make replay dependent on external state. Treating every delta as a committed decision would make incomplete actions appear authoritative. Reusing a kernel operation ID as a provider call ID would break correlation with a provider-selected ID.

## Compatibility and migration

Version 1 events without the optional field remain replayable. No migration is required for offline logs. The async entry point starts a fresh run and does not import an offline conversation. Existing TestKit users keep the same API. The [independent checks](../../tests/checks/compatible.test.ts) cover changed-ID rejection, an interrupted stream, observation correlation and replay without redispatch.
