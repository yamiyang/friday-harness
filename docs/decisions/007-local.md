# ADR 007 · Local project execution

**Accepted** · [ADR 008](008-review.md) updates the terminal default and review policy. · Supersedes the default workspace choices in ADRs 002–006.

## Context

A personal installation should edit a real working tree without provisioning a container. A hosted service must bind execution to an isolated tenant workspace. Docker remains useful for disposable sessions and SSH for a separate host.

## Decision

Select LocalBody for personal CLI sessions unless the caller or registry selects another destination. Keep the provider profile independent of execution policy. Preserve named and remote targets. Move virtual adapters and tools into TestKit. Require explicit file grants in the SDK and an explicit Body for non-local tenant scopes. Reject obsolete SDK fixtures before touching the host.

Share the session-bound operation ledger with Docker workers. Validate the scope, instance, execution identity and action before dispatch. During a session, duplicate delivery returns the recorded outcome and conflicting payloads fail. The ledger admits one active operation and at most 256 distinct execution IDs. It is never persisted. File changes survive process exit, receipts do not.

## Alternatives and consequences

A disposable container as the default would require a daemon, an image and a project transfer policy. Unrestricted shell access would give the model the caller's authority. LocalBody instead offers bounded text operations and a separate host shell opt-in with per-command approval. The [LocalBody guide](../local-body.md) documents path, credential and concurrency limits. A trusted project is a prerequisite. LocalBody cannot isolate untrusted tenants.
