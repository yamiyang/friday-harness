# ADR 004 · Scoped asynchronous Body execution

**Accepted for Phase 2** · [ADR 007](007-local.md) supersedes the earlier workspace default.

## Context

A synchronous string-returning port cannot describe progress, a lost acknowledgement or a delayed response. A cancelled connection can leave a write committed at the executor. Sending the write a second time may duplicate its effect.

## Decision

The runtime owns dispatch and settlement. A Body advertises capabilities, executes a scoped action, accepts cancellation and reports an execution receipt. The SDK intersects host policy, capability names and live grants. The model receives authorized definitions and optional environment-aware system instructions.

Separate operation identity from attempt identity. A read retry has a new execution ID. The mock deduplicates repeated delivery of an identical execution and rejects conflicting payloads. After an ambiguous write the runtime waits for a matching completed receipt. A session cannot send a new turn while reconciliation is pending.

## Alternatives and consequences

A generic promise would make streaming progress and correlation implicit. Automatic write retries would require downstream durability that the runtime cannot assume. Allowing an adapter to declare its own approval policy would transfer authorization to the execution side.

A host supplies trusted adapters through the SDK. A future remote implementation must authenticate the peer and enforce the scope at the worker. The current implementation provides no remote transport or process isolation.

## Compatibility and migration

Version 1 run events are unchanged. New manifests pin `body`. Historical manifests retain their original digest when replayed. Existing CLI profiles with `hands` still load. New profiles write `body`, and mixed profiles fail validation. The old trace getter and synchronous mock export remain available for existing callers. No profile rewrite or credential migration is required.

See the [protocol guide](../body.md) and [runtime tests](../../tests/unit/body-runtime.test.ts).
