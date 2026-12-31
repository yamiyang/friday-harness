# Friday Agent SDK

Friday Agent V3.1 exposes an ESM API for Node.js 22.18 and later. The standalone package includes TypeScript declarations and the Body adapters. It has no npm runtime dependencies.

Build and verify the archive with `pnpm pack:sdk`. Install it in your application with `npm install --ignore-scripts /path/to/fridai-sdk.tgz`. Use the archive from a trusted build of Friday. The CLI is distributed separately.

## Connect an application to a model

The public `openAICompatible` factory creates a model provider for a host such as Friday Being. It accepts the same compatible options as the CLI runtime.

```js
import { createFriday, openAICompatible } from 'fridai-sdk'

const provider = openAICompatible({
  baseURL: process.env.FRIDAY_BASE_URL,
  model: process.env.FRIDAY_MODEL,
  apiKey: process.env.FRIDAY_API_KEY,
  stream: true,
})
const result = await createFriday({ provider }).run('Explain database transactions.')
console.log(result.output)
```

## Compose a session

Start with `createFridaySession` for a conversation or `createFriday` for a single controllable run. The example accepts an application-owned model adapter and a scoped note service. The application supplies both. The index tells the model which records exist. A separate authorized tool reads a record on demand.

```ts
import {
  createFridaySession,
  type ContextProvider,
  type ModelProvider,
  type Plugin,
  type Scope,
  type ToolProvider,
} from 'fridai-sdk'

interface Notes {
  index(scope: Readonly<Scope>, signal: AbortSignal): Promise<string>
  read(scope: Readonly<Scope>, key: string, signal: AbortSignal): Promise<string>
}

function memory(notes: Notes) {
  const index: ContextProvider = {
    name: 'notes.index',
    version: '1',
    async provide({ scope }, signal) {
      const content = await notes.index(scope, signal)
      return [{ id: 'active', content, priority: 20 }]
    },
  }
  const lookup: ToolProvider = {
    name: 'notes',
    version: '1',
    tools: [
      {
        name: 'notes.read',
        description: 'Read a note from the current index by key.',
        fields: ['key'],
        write: false,
        approval: false,
        execute({ key }, { scope, signal }) {
          return notes.read(scope, key!, signal)
        },
      },
    ],
  }
  return { contextProviders: [index], toolProviders: [lookup] }
}

export function conversation(provider: ModelProvider, notes: Notes) {
  return createFridaySession({
    provider,
    providerId: 'application-model@1',
    ...memory(notes),
    grants: ['notes.read'],
  })
}
```

The same options work with the built-in OpenAI-compatible adapter. Replace `provider` and `providerId` with `baseURL`, `apiKey` and `model`. Keep credentials in the host. A custom `ModelProvider.generate(input, { signal })` streams events and ends with a completed reply and usage or an error. Use `input.system`, `previous`, `context`, `user`, `history` and `definitions` to construct the request. The internal `prompt` string alone omits dynamic data and conversation pairs. Honor `maxOutput` and the abort signal. The provider owns its own network deadline.

## Package the same capabilities as a plugin

Use plugins when initialization order or resource lifetime matters. With the declarations above, the application can open one scoped connection per run.

```ts
type Connection = Notes & { close(): Promise<void> }

export function notesPlugin(
  connect: (scope: Readonly<Scope>, signal: AbortSignal) => Promise<Connection>,
): Plugin {
  return {
    name: 'application.notes',
    version: '1',
    async setup(scope, signal) {
      const connection = await connect(scope, signal)
      return { ...memory(connection), dispose: () => connection.close() }
    },
  }
}
```

Pass `plugins: [notesPlugin(connect)]` in place of `...memory(notes)` and keep the grant. Both paths use the same provider contracts. A plugin cannot add grants. Use trusted in-process code only. Host tools run in the application even when the selected Body runs in Docker or over SSH.

- **Lifetime** — Each session turn is a new run. Setup receives a detached scope and an abort signal. Declare prerequisite plugin names with `depends`. Dependencies open first. Unrelated plugins follow registration order. Duplicate names, missing dependencies and cycles fail before setup. Bump the version when behavior changes. The manifest records plugin, context and tool provider versions.
- **Cleanup** — Resources stay open through pauses, approvals and uncertain writes. Setup failures unwind earlier bindings. Terminal runs release bindings in reverse order. A late setup result after cancellation is also released. The synchronous `cancel()` starts cleanup. An active run promise normally waits for terminal cleanup. Dispose failures cannot change a committed result.
- **Deadlines** — `extensionTimeoutMs` defaults to 30,000 ms per setup, context request, host tool call, receipt lookup or disposal. It bounds asynchronous waiting. Blocking JavaScript and external work that ignores a signal can continue. A timed-out write requires reconciliation.

## Context and authority

The host controls scope, grants and instruction privileges. Bind private storage to the authorized identity and workspace. Validate access for every lookup, including model-supplied keys. Non-local scopes require an explicit Body or an explicit bodyAccess setting. Import adapters such as `LocalBody`, `connectDocker` and `connectSSH` from `fridai-sdk/body`. Local sessions using only host tools need no project directory.

1. Before each inference, including after a tool result, providers receive the scope, current user text and step ID. The same fragment ID can recur on later steps. IDs must be unique within a provider on each step.
2. The compiler reserves the base request and current tool history first. It admits whole required fragments, then whole optional fragments, ordered by descending priority with stable ties. Recent conversation pairs fit in the remaining space. The context estimator counts UTF-16 code units. It does not predict provider billing.
3. Fragments default to data. The compatible adapter sends them as a separate user message before the current request. Only providers named in the host's `instructionProviders` list may use `trust: 'instruction'`. Never use instruction privileges for retrieved notes. Invalid context stops inference with `CONTEXT_ERROR`. Required overflow returns `CONTEXT_LIMIT`.
4. Tools have required string fields. Names must remain unique when dots become underscores on the wire. A write requires `approval: true`. In a session, pass a reviewer as the second argument to `send`. Missing approval denies the action. In a single run, inspect `state.approval` and call `approve` or `deny` with the exact action and tool step ID.
5. Use `operationId` for idempotency and `executionId` for a particular attempt. Return a string receipt. If a dispatched write loses its receipt, the run enters `needs_reconciliation`. Implement `inspect(executionId)` and call `reconcileBody()` on the original session or run. Only a matching completed receipt can resolve the uncertainty. Never repeat a write to find out whether it succeeded.

Use `onToolResult` for committed tool observations and `subscribe` on a single run for journal events. Replay reconstructs committed state without invoking providers. Run journals and cached receipts live in memory. The application owns durable knowledge, scheduling and cross-run accounting.

## Transfer Bodies to an agent

`bodyTransfers` is the owner's interface for deciding which Bodies an agent may use. It lists them, saves each choice, applies expiry, issues grants and revokes the previous ones. A client only calls it and shows the result.

```js
import { bodyTransfers } from 'fridai-sdk'

const bodies = bodyTransfers({ home, root, env: process.env })
bodies.list('River')
bodies.transfer('River', 'private')
bodies.transfer('River', 'borrowed', 8, 'build')

const link = bodies.connect('River', { tenant, workspace, principal })
const bodyAccess = link.grant(session) ?? null
await link.release()
```

- `list(name)` returns every Body from the [registry](commands.md) with its `policy`, `active`, `available` and `terminal` state. `inspect(name, body?)` returns one. A null policy means the file is unreadable and access is closed.
- `transfer(name, relationship, hours?, body?)` accepts `none`, `private`, `shared` or `borrowed`. The Body defaults to `local`. Only `borrowed` takes a lease, from 1 to 720 hours. Invalid input throws `INVALID_LOCAL_POLICY` and an unknown Body throws `BODY_NOT_FOUND`. Neither saves anything.
- `connect(name, recipient, trust?)` serves one agent. Call `grant(session)` before each turn. A changed transfer replaces only that Body's grant. With nothing lent it returns undefined. An unreadable policy or registry throws.

Each pair of agent and Body has an independent transfer. LocalBody starts out shared and every other Body starts out closed. A saved choice belongs to the exact destination, so a name reused for another host grants nothing. Pass `undefined` as the name for Friday Agent. Hosts can set `enabled: false` or `exec: false`, and no transfer overrides them. Set `FRIDAY_BODY_EXEC=1` in `env` to offer a terminal on the other Bodies. Never let a model reach `transfer`.

With LocalBody alone the tools keep their usual arguments. Otherwise every file and terminal tool takes a required `body` name, and each call follows the relationship of the Body it names. `combineBodyGrants` builds the same kind of set from grants you issue yourself. The model sees names and a general description, never an address.

SSH, Docker and remote workers connect on first use. An unreachable one fails that call and the turn continues. A broken connection is replaced on the next call, which can start with an empty workspace. Files in those containers last until the conversation changes, the transfer changes or the connection is released.

## Verify the distribution

`pnpm pack:sdk` installs the built archive offline into a temporary directory and compiles a strict TypeScript consumer against its public exports. That consumer exercises an approved memory write, a refreshed index, a later read and the legacy compatible configuration using synthetic responses. No model credentials are needed.

## Grant access to a Body

An agent can run with no execution environment. Set `bodyAccess: null` to disable Body tools explicitly while retaining separately granted plugins. To provide a workspace, the trusted host chooses an adapter, binds its owner and issues a handle for the caller. Never let the model or a client choose the owner, principal or review policy.

| Relationship | Default approval | Requirement |
| --- | --- | --- |
| `private` | Automatic inside the grant | The principal owns the Body |
| `shared` | Review sensitive actions | Each principal gets a separate grant |
| `borrowed` | Review each action | Set a future `expiresAt` in epoch milliseconds |

```js
import { createBodyAuthority, createFridaySession } from 'fridai-sdk'
import { LocalBody } from 'fridai-sdk/body'

export async function readProject(provider, root, message) {
  const owner = { tenant: 'local', workspace: 'project', principal: 'user', session: crypto.randomUUID() }
  const body = new LocalBody({ scope: owner, root })
  const scope = { ...owner, principal: 'friday', run: crypto.randomUUID() }
  const grant = createBodyAuthority(body, owner).issue({
    relationship: 'shared',
    principal: scope.principal,
    session: scope.session,
    capabilities: ['fs.read'],
  })
  try {
    const session = createFridaySession({ provider, scope, bodyAccess: grant })
    return await session.send(message)
  } finally {
    grant.revoke()
    await body.close()
  }
}
```

A handle works only in the issuing SDK instance, for its tenant, workspace, principal and session. It cannot be restored from JSON. The runtime records the grant ID, relationship and approval policy in the manifest. The adapter and the grant must both allow an operation. Revocation and expiry block new dispatches. They do not undo prior effects, stop in-flight work or erase context already delivered to the model.

The owner may set `approval` to `automatic`, `sensitive` or `always`. The session denies review requests without a callback. Restrict files to a relative subtree with `directory`. Paths stay relative to the workspace root. A subtree grant cannot include `sandbox.exec`. A local command runs on the host and can leave the workspace. Use Docker for isolation.

### Consent by the Body owner

Pass `verify` when the Body belongs to someone else. Each action that needs review then requires the owner's signature. A `true` from the session callback is not enough.

```js
import { createBodyAuthority, ownerReview } from 'fridai-sdk'

export function lend(body, owner, permission, verify, askOwner) {
  const grant = createBodyAuthority(body, owner, Date.now, { verify }).issue(permission)
  const review = ownerReview(grant, ({ challenge }) => askOwner(challenge))
  return { grant, review }
}
```

Give `review` to `session.send`. `askOwner` delivers the challenge to the owner and returns the signature, or `undefined` after a refusal. The owner's side calls `parseConsent` and displays its result, never a description sent by the borrower. A signature covers one execution of the exact arguments and expires after ten minutes unless `lifetimeMs` is set. Without a valid signature the action does not run. The model receives an `UNAVAILABLE` result and the turn continues.

`ownerReview` also accepts a set of Bodies. It then asks about the Body named in the call and passes that Body's grant as the second argument, so the host can find the right owner. `selectBody(grant, action)` returns the same choice without asking. For conversations with someone other than the owner, pass `consent: { verify }` to `bodyTransfers`. Every action on a shared or borrowed Body then needs a signature, including plain reads. A private Body stays automatic. See [ADR 010](decisions/010-a2a.md).

Keep plugin permissions in `grants`. They cannot expand Body access. Omit `bodyAccess` to use the legacy adapter API. Combining it with `body`, `root`, `tools` or `reviewReads` fails at configuration time.

## Recovering from tool failures

A failed call can still produce a useful turn. Friday records an observation for an authorized tool with invalid fields, an unsuccessful read, or a write known to have had no effect. The next request includes the original call ID and a tool result such as `{"ok":false,"error":{"code":"NOT_FOUND","message":"No matching item was found. Check the reference or use a different source."}}`. The model can correct the request, use another authorized tool or answer with the available evidence. Every additional inference consumes the existing step and token budgets.

Import `ToolFailure` from the SDK and throw `new ToolFailure('CONFLICT')` only when the adapter can guarantee that no change took place. A Body can instead emit a failed event with `outcome: 'not_applied'`. Other supported codes are `INVALID_ARGUMENTS`, `NOT_FOUND`, `UNAVAILABLE` and `TOOL_FAILED`. The runtime uses fixed messages to keep exception text and stack traces out of model input. Ordinary string results retain their original content.

Failed observations carry `failed: true` in history and pass a third argument of `true` to `onToolResult`. Store that flag separately from tool output. A file can contain arbitrary JSON. A cancelled run, a denied or revoked grant, or a write with unknown effects still stops automatic execution. Reconcile uncertain writes before continuing.

## Reasoning effort

A trusted host can set `reasoningEffort: () => 'high'` on a session. The callback can return `low`, `medium`, `high` or `undefined`. Injected providers receive the value on `ChatInput.reasoningEffort`. Compatible requests carry `reasoning_effort` only when a value is supplied. This request does not guarantee that the model will honor it. The default CLI supplies no value.

For HTTP 400 or 422 explicitly reporting an unsupported effort parameter, the adapter omits the field and resubmits once under the same deadline. That adapter instance omits the field on future requests. The fallback does not change prompts, output limits, permissions or tools.
