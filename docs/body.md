# Body Protocol v1

[Handbook](README.md) / Execution

The Brain proposes a tool call. The kernel validates arguments, applies the budget and checks approval. The runtime records a claim and rechecks authority. Only then can a Body perform an operation.

The CLI defaults to [LocalBody](local-body.md) in the current project. The SDK accepts a host-supplied async adapter. Phase 3 adds a [remote Docker worker](remote-body.md) with a session-scoped adapter, optional approved shell commands and in-memory receipts.

## Managed sessions

Use `connectDocker({ scope })` or `connectSSH({ scope, target })` from `@friday/body`. Use the same tenant, principal, workspace and session in `createFridaySession` and provide a fresh run ID. Supply `handle.body` to the SDK and always `await handle.close()` in a finally block. Both connectors accept a pinned image ID and an explicit `exec` boolean. SSH also accepts `agentSocket` for client-side authentication. [Setup and runtime limits](commands.md) apply to the CLI and SDK.

## Connect an adapter

The SDK takes a Body instance through `createFriday` or `createFridaySession`. Use one instance per session. Bind the adapter to the trusted principal before exposing it to callers. The following TypeScript example adds a read-only lookup tool. It assumes a configured gateway with function calling and may incur charges.

```ts
import { createFriday, type Body } from '@friday/agent'

const body: Body = {
  id: 'catalog@1',
  async capabilities() {
    return ['catalog.lookup']
  },
  async *execute({ action, executionId }, signal) {
    if (signal.aborted || action.name !== 'catalog.lookup') {
      yield { type: 'failed', executionId, retryable: false }
      return
    }
    yield { type: 'progress', executionId, message: 'Looking up item' }
    const result = action.args.item === 'version' ? '1.0.1' : 'NOT_FOUND'
    yield { type: 'completed', executionId, result }
  },
  async cancel() {},
  async inspect(executionId) {
    return { executionId, status: 'unknown' }
  },
}

const agent = createFriday({
  baseURL: process.env.FRIDAY_BASE_URL!,
  apiKey: process.env.FRIDAY_API_KEY!,
  model: process.env.FRIDAY_MODEL!,
  body,
  tools: [{ name: 'catalog.lookup', fields: ['item'], write: false, approval: false }],
  grants: ['catalog.lookup'],
  prompt: { projectRules: 'Use the catalog for version checks.' },
  onBodyEvent: event => console.log(event.message),
})

const state = await agent.run('Look up the version in the catalog.')
console.log(state.status, state.output)
```

Only registered tools that the Body advertises and the host grants are visible. The host owns schemas and write policy. Capabilities can narrow access. An adapter cannot add tools by returning extra names. Custom tools cannot override the built-in catalog. Custom writes require approval. The model never selects a Body. Choose another adapter by creating a new run or session.

For unit tests, import `MockBody` from `@friday/testkit` and inject `body: new MockBody(files, env)`. The production SDK rejects the former top-level `files` and `env` fixture options. The command line never offers a test destination.

## Dispatch and recovery

| Boundary | Contract |
| --- | --- |
| Admission | The SDK snapshots host policy and pins the Body ID in the manifest. Supply a stable, versioned adapter ID and unique run scopes. |
| Request | Version 1 carries scope, Body ID, manifest digest, operation ID, execution ID, attempt number and action. The abort signal stays local. The request excludes gateway configuration, prompts and unrelated tool history. Tool arguments may still contain sensitive user data. |
| Execution | `capabilities(scope)` is checked again before dispatch. `execute(request, signal)` streams progress and a terminal event. Responses must match the execution ID. |
| Observation | Progress is transient. Only a completed string result becomes an observation. Replay folds facts without calling a Body. |
| Retry | A read explicitly marked retryable may use the kernel retry budget. The operation ID remains stable while the execution ID changes. A dispatched write is never retried. If its result is missing or not trustworthy, the runtime calls `inspect` once. A matching completed receipt becomes the result. Otherwise the model receives the tool error `OUTCOME_UNKNOWN` and the run continues. |
| Cancellation | `agent.cancel()` aborts local consumption and requests cancellation by execution ID. A late reply cannot settle a cancelled operation. Cancellation alone cannot prove that a write never reached a worker. |
| Reconciliation | A run cancelled during a write enters `needs_reconciliation`. Call `await agent.reconcileBody()` or `await session.reconcileBody(review)` to settle it. The runtime accepts a completed receipt for the matching execution from the pinned adapter. An unknown outcome leaves the session blocked. A previously cancelled run stays cancelled after reconciliation. |

The [wire acceptance check](../tests/checks/compatible.test.ts) round-trips requests and receipts through JSON, duplicates delivery, loses a reply and reconciles a single write in a temporary local project. Local receipts live in memory. A network adapter must implement its own authentication, scope authorization, durable idempotency, deadlines, cancellation and receipt retention. These guarantees cannot be inferred from an ID or digest alone.

## System instructions

CLI `run` and `chat` send a system message assembled by the [harness](../packages/harness/src/index.ts). It describes identity, verification, tool use, environment limits and the currently authorized tool names. The SDK enables these instructions with `prompt: {}` and accepts optional trusted `projectRules` and `preferences`. Omitting `prompt` preserves earlier SDK behavior. The CLI connectivity probe stays tool-free and sends no system message.

Instruction text consumes the context budget before history trimming. The manifest records a template version and settings digest. User text and observations retain their own message roles. The kernel and the execution adapter remain responsible for authorization.
