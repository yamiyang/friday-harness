# ADR 001 · Recovery requires fresh authority

**Accepted for the offline core**

## Problem

If a worker disappears after a write, a missing receipt cannot prove whether the change reached the workspace. Treating the last request as a retry can duplicate a write. Trusting the old worker indefinitely can let it mutate a run after takeover.

## Decision

Bind a run to a trusted scope and check the current lease generation on scoped reads and commits. A replacement worker gets a fresh journal and artifact cache. The simulator retains the model cursor, virtual workspace and registry outside that worker. A stale worker cannot commit, subscribe, or use the scoped trace getters.

Pin resource versions in the manifest. Validate an approval against the pending call and its exact arguments, then recheck live grants. A subscriber can revoke a grant between claiming an effect and invoking the port, so the dispatcher checks both boundaries. Filter revoked tools and their prior observations from the next model request. Never rewrite the audit trail.

Retry reads within budget. When a write outcome is unknown after a worker is lost or a run is cancelled, the trusted caller must verify it externally and pass the observed result to `reconcile`. If cancellation was requested, record that result and finish cancelled. Do not schedule another model request.

## Alternatives and consequences

Automatic retry favors availability at the cost of duplicate writes. Relying on snapshots alone loses evidence of unsettled attempts. Friday instead waits for verification when unsure. In Phase 1 the caller controls the simulator, including its clock and identities. This is a test boundary, not production authentication or a physical sandbox.

## Amendment

A live run no longer stops when a write returns no trustworthy result. The runtime looks up the receipt once. Failing that, it reports `OUTCOME_UNKNOWN` to the model, which can inspect the workspace and decide. The runtime itself still never repeats a write. Stopping the whole run lost all other progress for failures as ordinary as a slow command.

## Compatibility

The initial event format is version 1. There is no previous persisted release to migrate. An incompatible snapshot is rejected. The caller can replay a valid full event stream without supplying the snapshot. Future event versions require explicit migration or rejection tests.
