# ADR 009 · Composition and trusted plugins

**Accepted for V3.1** · Applies to the public Node.js SDK.

## Context

An application may own identity, a memory graph and a model adapter while sharing Friday's approval, cancellation and recovery rules. A static prompt can become stale immediately after a tool call. A second execution loop in the application would have to reproduce the kernel's checks.

## Decision

The [SDK](../sdk.md) accepts a model provider, ordered context providers and scoped tool providers. A lightweight plugin groups contributions and manages per-run resources. The host supplies the model, scope, instruction allowlist, Body and grants. Only trusted code may run inside the host.

Context preparation runs before each model dispatch. Retrieved data has a separate channel. The host must explicitly allow a provider to supply system instructions. The version manifest identifies providers without recording their private context payloads. Replay reconstructs committed facts and never runs a plugin again.

The router combines host tools and the selected Body behind the existing execution port. It binds handlers before approval, translates the delegated Body ID and sends receipt checks back to the original route. A timeout after dispatch leaves a write uncertain. Host tools must provide their own durable idempotency when external state can change.

## Alternatives and consequences

A mandatory plugin manager would add lifecycle work to a single stateless context function. A callback that executes model suggestions directly would bypass kernel checks. Direct composition and plugin registration therefore converge before manifest resolution. No package scanning, remote installation or plugin isolation is provided.

## Compatibility and migration

Existing compatible options, session methods, CLI commands and Body envelopes remain supported. The optional description and context fields require no persisted event migration. New manifests identify the V3.1 agent. SDK consumers can install the standalone archive and switch imports to `@kinyo/harness` and `@kinyo/harness/body`. Friday Chat can keep its pinned source snapshot until its own dependency upgrade. Long-term memory stores, cross-run budgets and independent lifecycles remain application responsibilities.
