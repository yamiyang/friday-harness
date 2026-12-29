# ADR 005 · A session-bound Docker worker

**Accepted for Phase 3** · [ADR 007](007-local.md) supersedes the earlier workspace default.

## Decision

Use a private, loopback HTTP worker and one Linux container per session. A trusted operator provisions the scope and a random bearer credential on both sides. The worker has no model client. Docker access belongs to the worker host adapter. The kernel and runtime continue using [Body Protocol v1](../body.md).

A JSON POST to `/v1/body` carries version 1, the binding and a method. The binding contains tenant, workspace, principal and session. The worker verifies the bearer and binding before accessing the ledger. A connect response advertises a fresh instance ID and allowed tools. Subsequent calls carry that ID. The client rechecks the instance during discovery and rejects replacements.

- Execute takes a scoped BodyRequest, checks the instance, action, operation and attempt, records the request fingerprint and returns a receipt. Only reads may have later attempts.
- Inspect takes the execution ID. The client polls while the receipt is running. A response lost in transit can be looked up without repeating the effect.
- Cancel records an early tombstone or aborts active work. A late completion cannot replace a cancellation. A cancelled receipt does not prove that no effect occurred.

## Consequences

One process and container per binding make workspace ownership explicit. The small in-memory ledger keeps identical deliveries idempotent during that worker lifetime. No host mounts, image selection by the model, or automatic migration are allowed. A connection to a replacement machine requires a fresh adapter and explicit review of unresolved work.

A private tunnel avoids a publicly exposed listener and certificate provisioning in the worker. A future outbound worker pool would need authenticated registration, durable leases, shared receipts and tenant quotas. A pooled daemon with a shared writable workspace would violate this version's ownership rule. The Docker daemon is privileged and the Linux kernel is shared. Do not offer this worker directly to mutually untrusted tenants.

## Migration

Both CLI aliases keep the current profile and default Mock Body. Opt in with `--remote` on chat or run. The wire version is required and unknown versions fail closed. The worker never falls back to local execution. No persisted schema changes are needed.

[Setup, approval boundaries and limits](../remote-body.md)
