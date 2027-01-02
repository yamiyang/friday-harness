# ADR 003 · Terminal authority and session lifetime

**Accepted for Phase 2.2 and 2.3** · [ADR 007](007-local.md) supersedes the earlier workspace default. [ADR 008](008-review.md) updates review behavior.

## Context

A conversation needs memory between requests. A user also needs a reliable way to distinguish a proposed virtual write from an authorized one. A script feeding a prompt through a pipe must never act as an approver.

## Decision

Keep the CLI as a client. Only its Node entry point reads a trusted home profile, resolves environment variables and opens terminal prompts. The command layer accepts injected I/O and delegates to the SDK. Only the compatible provider sends network requests.

A session owns Mock Body and a bounded list of exchanges. Completed turns keep the question and answer; stopped turns also keep the reason, streamed text and committed tool results as a host note. Each turn derives a run name from a validated scope and uses a separate journal and budget. The SDK checks the exact pending action and operation key each time a reviewer returns a decision. Approval is denied by default. The terminal requires three interactive streams and human confirmation for each write.

## Alternatives and consequences

Reopening a completed run would weaken the kernel's terminal-state invariant. Flattening chat into a prompt would lose role boundaries. Reading a profile from a working directory could let an untrusted repository choose a destination for a host credential. Friday keeps the profile under the user's home and separates successful exchanges from the current tool protocol.

A denied second write leaves the first approved write intact. The user can still read the previously approved contents in the same session. Model endpoints receive conversation data and may charge per call.

## Compatibility and migration

The single-run SDK and offline TestKit retain their entry points. No stored event schema changes are needed. The CLI introduces an optional user-managed profile and never migrates or overwrites it automatically. The [CLI checks](../../tests/checks/cli.test.ts) verify role separation and session isolation with an injected streaming provider.
