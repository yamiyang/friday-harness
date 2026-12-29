# ADR 006 · Managed local and SSH sessions

**Accepted** · [ADR 007](007-local.md) supersedes the earlier workspace default.

## Context

A user with Docker access or a trusted SSH login should be able to start work without provisioning an HTTP worker, a token, a binding and a tunnel. Preserve that deployment for hosts that need a separately managed service.

## Decision

The CLI owns a versioned registry independent of model configuration. Management uses the same [command conventions](../commands.md) for both aliases. The user controls the destination. The model only sees the selected environment's capabilities. The SDK exposes `connectDocker` and `connectSSH`. Both return a Body and an asynchronous close function.

Each invocation generates a session scope. Local Docker calls a session worker directly. SSH sends the bundled worker through a single authenticated channel. The first newline-delimited JSON frame carries the version, scope, optional image and execution policy. Subsequent frames wrap Body requests and responses in a channel sequence number. The request includes the protocol version and binding. Sequence IDs correlate the transport. Execution IDs deduplicate the operation at the worker. The same discovery, approval, receipt and cancellation contracts apply across adapters.

The remote shell receives a fixed deployment script parameterized by the bundle length and digest. The destination is a separate SSH argument. Tool payloads travel after the bundle as data. OpenSSH authenticates the peer. Only a trusted destination is suitable. The digest checks transfer integrity and cannot protect a client from a dishonest execution host.

## Consequences

Managed sessions reuse the existing Docker isolation policy. They require no listening port on the Brain. Receipts remain in memory. A broken SSH connection cannot silently switch workers or replay a write. Each new CLI invocation creates a separate workspace. No model profile migration is required.

## Future outbound connections

**Proposal only.** For a machine reachable only through outbound connections, a resident worker could dial a private WSS service shared with the Brain. The service would resolve a stable device ID to its current connection. The same saved-name selection could reference that device.

Enrollment would require a trusted service address and a short-lived, single-use pairing challenge bound to an authenticated tenant. The operator would confirm the device identity before issuing a revocable credential. Do not put credentials in URLs, model prompts or the CLI registry. [RFC 6455 section 10.5](https://www.rfc-editor.org/rfc/rfc6455.html#section-10.5) leaves client authentication to the application.

Separate enrollment from connection recovery. Reauthenticate each connection, renew its lease, fence the old generation and rediscover capabilities. Preserve worker identity and reconcile pending execution IDs before resuming. Require durable receipts before promising recovery across worker restarts. Reconnection alone cannot establish whether a write ran. This release has no pairing service, WebSocket endpoint or automatic device discovery.
