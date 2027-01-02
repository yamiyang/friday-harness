# Friday Harness SDK

Friday Harness V3.1 exposes an ESM API for Node.js 22.18 and later. The standalone package includes TypeScript declarations and the Body adapters. It has no npm runtime dependencies.

Build and verify the archive with `pnpm pack:npm`. Install it in your application with `npm install --ignore-scripts ./dist/npm/kinyo-harness.tgz`. Use the archive from a trusted build of Friday. Both npm names include the CLI. For the npm preview, install `@kinyo/harness@next` or `friday-harness@next` and use that name consistently in imports.

## Connect an application to a model

The public `openAICompatible` factory creates a model provider for a host such as Friday Being. It accepts the same compatible options as the CLI runtime.

```js
import { createFriday, openAICompatible } from '@kinyo/harness'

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
} from '@kinyo/harness'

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
- **Turn limit** — `turnTimeoutMs` bounds one turn, including condensing and reviews. It defaults to 999 minutes. At the limit the agent cancels the turn, emits an `error` event with the code `turn_timeout` and aborts the signal passed to the reviewer. In a single run, watch `run.expired` instead. A write in flight still requires reconciliation, which starts a new limit.
- **Model limits** — One model response may hold up to 1,048,576 characters of text, reasoning and tool arguments. A longer one stops with `output_limit`. A turn has no such limit. The built-in adapter also ends a request after `timeoutMs`, 60 seconds by default, so a silent model cannot hold a turn. An injected provider sets its own deadline.
- **Deadlines** — `extensionTimeoutMs` defaults to 30,000 ms per setup, context request, host tool call, receipt lookup or disposal. It bounds asynchronous waiting. Blocking JavaScript and external work that ignores a signal can continue. A write that times out is reported to the model as `OUTCOME_UNKNOWN`.

## Context and authority

The host controls scope, grants and instruction privileges. Bind private storage to the authorized identity and workspace. Validate access for every lookup, including model-supplied keys. Non-local scopes require an explicit Body or an explicit bodyAccess setting. Import adapters such as `LocalBody`, `connectDocker` and `connectSSH` from `@kinyo/harness/body`. Local sessions using only host tools need no project directory.

1. Before each inference, including after a tool result, providers receive the scope, current user text and step ID. The same fragment ID can recur on later steps. IDs must be unique within a provider on each step.
2. The compiler reserves the base request, then whole required fragments. Current tool history gets the remaining space and gives way when it is short. Whole optional fragments and recent conversation pairs use what is left. Fragments follow descending priority with stable ties. The context estimator counts UTF-16 code units. It does not predict provider billing.
3. Fragments default to data. The compatible adapter sends them as a separate user message before the current request. Only providers named in the host's `instructionProviders` list may use `trust: 'instruction'`. Never use instruction privileges for retrieved notes. Invalid context stops inference with `CONTEXT_ERROR`. Required overflow returns `CONTEXT_LIMIT`.
4. Tools have required string fields. Names must remain unique when dots become underscores on the wire. A write requires `approval: true`. In a session, pass a reviewer as the second argument to `send`. Missing approval denies the action. In a single run, inspect `state.approval` and call `approve` or `deny` with the exact action and tool step ID.
5. Use `operationId` for idempotency and `executionId` for a particular attempt. Return a string receipt. Implement `inspect(executionId)` so a lost receipt can be found again. A failing tool never ends the run. The failure becomes the tool result and the model decides what to do next. If a write fails without a receipt, that result is `OUTCOME_UNKNOWN`, which tells the model to check the current state before repeating it. Throw `ToolFailure` when you know that nothing was applied. A run cancelled during a write enters `needs_reconciliation`. Call `reconcileBody()` on the original session or run to settle it.

`onEvent` streams a turn as typed messages. `reasoning.delta` and `text.delta` come from the model. `completed` can carry a tool call. `system` comes from the agent itself, in Chinese or English to match the request. Display it apart from the answer. It is not part of `output` or the archive. Compaction notices are transient; a budget reminder is also added to `ChatInput.system` of the request it announces and is never stored in later turns.

When a run fails, `explainFailure(code, request, acted)` returns the sentence to show. Pass the state's `output` or a model error code. Set `acted` if a tool with side effects may have run. A client can display that text without knowing the codes. `localize(request, chinese, english)` picks the wording for a host's own messages the same way.

Use `onToolResult` for committed tool observations and `subscribe` on a single run for journal events. Replay reconstructs committed state without invoking providers. Run journals and cached receipts live in memory. The application owns durable knowledge, persistence and cross-run accounting. The in-process turn queue below orders and serializes submitted work.

## Turn queue and priorities

`createTurnQueue(options)` schedules generic turn or job functions for one or more agents. A host such as Being submits each pending message instead of running overlapping session turns or keeping its own dirty flags.

```ts
import { createFridaySession, createTurnQueue } from '@kinyo/harness'

const queue = createTurnQueue({ concurrency: 4 })
const session = createFridaySession({ provider, providerId: 'being-model@1' })

function submit(message: { id: string; agent: string; source: string; text: string }) {
  const priority =
    message.source === 'a2a' || message.source === 'group-mention' || message.source === 'owner'
      ? 'urgent'
      : message.source === 'group-poll' || message.source === 'subconscious'
        ? 'low'
        : 'normal'
  return queue.enqueue({
    id: message.id,
    agent: message.agent,
    priority,
    run: (signal) => session.send(message.text, undefined, undefined, signal),
  })
}

const handle = submit({ id: 'msg-1', agent: 'friday', source: 'a2a', text: 'Fix the build.' })
const outcome = await handle.result // { status: 'completed', value: state }
```

A job carries an `id`, an `agent`, a `priority` and a `run(signal)` function. `priority` is `low`, `normal` (default) or `urgent`. `enqueue` returns a handle with `id`, `agent`, `priority`, `state`, `result` and `cancel()`. `result` resolves to `{ status: 'completed', value }`, `{ status: 'failed', error }` or `{ status: 'cancelled' }`; it does not reject when the job throws.

- **Order and single-flight** — Pending jobs start in descending priority order and FIFO within one priority. At most one job runs per `agent` at a time. `concurrency` optionally caps running jobs across agents; it defaults to unlimited.
- **Duplicates** — Enqueuing an `id` that is still pending or running returns the existing handle and never starts a second run. A settled id can be submitted again.
- **Preemption** — A higher-priority pending job aborts a lower-priority running job for the same agent, or a lower-priority running job occupying a full global slot. The aborted job is requeued with its original handle and queue position. Set `preemptible: false` on a job or `preempt: false` on the queue to opt out. A preempted job that finishes normally before noticing the signal completes instead of running again.
- **Cancellation** — `handle.cancel()` or `queue.cancel(id)` removes a pending job or aborts a running one and settles its handle as cancelled immediately. The agent slot remains occupied until the underlying `run` promise settles, so a cancelled job never overlaps its successor. Jobs must honor the signal to release promptly.
- **Failures and events** — A thrown error settles only that job and scheduling continues. `onEvent` observes enqueued, started, preempted, requeued, cancelled and settled transitions; observer failures are ignored. `stats()` reports pending and running counts.

Pass the queue's signal as the optional fourth argument to `session.send(user, review, images, signal)`. Aborting it cancels the active turn and aborts a pending review signal. `createTurnQueue` is in-process, matching the in-memory run journals; a host that needs scheduling across process restarts persists its pending ids and re-enqueues them.

## Budgets and reminders

Set `budget` on `createFriday` or `createFridaySession` to give a turn explicit step, wall-clock and token budgets. Before a budget runs out, the agent reminds the model once at each configured threshold so it can wrap up; only exhaustion stops the turn.

```ts
const session = createFridaySession({
  provider,
  providerId: 'being-model@1',
  budget: { steps: 40, timeMs: 10 * 60_000, tokens: 32_000, thresholds: [0.8, 0.9] },
})
```

- `steps` and `tokens` set the kernel step and output-token limits. `timeMs` sets the turn timeout. They map onto `limits.steps`, `limits.tokens` and `turnTimeoutMs`; setting the same field to a different value throws `AMBIGUOUS_BUDGET`. Without `budget`, existing limits and defaults are unchanged.
- `thresholds` defaults to `[0.8, 0.9]`: fractions of a budget consumed, in ascending order within `(0, 1)`. Each threshold fires at most once per budget per turn. If one request crosses several thresholds or budgets, they are combined into one system message. Token consumption counts charged output plus the reservation held for the current request.
- Before each model request the agent checks the step count, token usage and elapsed time. A crossed threshold appends the reminder to `ChatInput.system` for that request and emits one `system` agent event. The reminder is not part of `state.output`, tool history, the archive or later turns. A throwing `onEvent` observer cannot stop the turn.
- Reminders do not relax any limit. Exhaustion still ends the turn: `step_limit_reached` or `budget_exhausted` from the kernel, and `turn_timeout` from the wall-clock limit. Invalid budget values throw `INVALID_BUDGET`.

## Long conversations

Pass an `archive` to condense old history instead of dropping it. `createContextArchive()` keeps the record in memory. Implement `ContextArchive` to persist it. Wrappers of one record should expose the same `shared` object so background preparation and a turn at the hard limit coordinate instead of condensing it twice. An archive belongs to one authorized conversation. Supply a new one when that authorization ends. It cannot be combined with `previous`.

```ts
import { createContextArchive, createFridaySession } from '@kinyo/harness'

const session = createFridaySession({
  provider,
  archive: createContextArchive(),
  onCompaction: (event) => console.error(event.type),
})
```

The space for history is what remains after instructions, tools and required fragments. Two watermarks use it, so the user does not wait for a summary at the hard limit.

1. At 60 percent (`PREPARE_AT`), a host may call `prepareCompaction` in the background. It writes one level 1 block for older completed turns and older tool messages of a turn still in progress. Recent messages have a target of 15 percent of the available history space. The newest tool result stays even if it exceeds that target. Below the watermark, or while a preparation for the same archive is running, the call returns without a second model call. If the model fails or the signal aborts, nothing is stored. The running turn is not touched and receives no notice.
2. At 85 percent, a turn needs room before its model request. If a background preparation for the archive is in flight, the turn waits for it and reuses its block. Only when no sufficient block exists does the turn condense itself.

When a turn condenses itself:

1. At the early watermark, if multiple tool results each exceed the recent-history target, show excerpts of the older large results before scheduling a summary. The latest result stays intact if it fits. At the hard watermark, try shortening old tool output first. This needs no model call. Keep this shortcut only if it reduces usage to about 30 percent (up to 40 percent for a large latest result). All originals remain available through `context.recall`.
2. Otherwise write one level 1 block covering every message since the last block. Recent messages have a target of 15 percent of the available history space. The newest tool result stays even if it exceeds that target. The current request always stays.
3. Keep at most three blocks per level. A fourth merges the two oldest into the next level, carrying upward. From old to new, levels never rise.
4. When notes and their labels, including the header, exceed 15 percent of the available history space (at most 24,000 characters), the oldest block absorbs its neighbour. This leaves about 70 percent free after a typical summary. The final block and the newest tool call can exceed their targets in tight windows.

The engine picks each merge. The model only writes the note. A first note targets the smallest of 3,000 characters, a twentieth of the context and a fifteenth of the available history space. A merged note targets half as much. A note over budget by a quarter is returned for shortening at most twice, then cut. If the model fails or the token budget cannot cover the call, a turn stores an excerpt and continues.

Use `onHistory` to observe `{ size, room, allowed }` after each fitted request. A host can prepare ahead while the conversation is idle or when a turn grows:

```ts
import { PREPARE_AT, prepareCompaction } from '@kinyo/harness'

const release = new AbortController()
const prepared = prepareCompaction({
  archive,
  limit: context,
  allowed: (tool) => allowedTools.has(tool),
  room,
  ask: (system, user, budget) => summarize(system, user, budget, release.signal),
  signal: release.signal,
})
```

`ask` performs the summary model call. The host owns its concurrency, cancellation and accounting. `prepareCompaction` chains requests for one archive, so a turn that reaches the hard limit awaits the same call instead of starting another. A committed block is an ordinary archive block: the next request uses its note and `context.recall` without running a model call for condensation.

- **Originals** — Every message and block stays in the archive with its lineage. Once history has been condensed, the model can read them through the built-in `context.recall` tool using references such as `B#3`, `msg#12` or `msg#12-20`. Results are paged. Notes are lossy, so the model must recall exact wording. Text from a tool that is no longer granted is withheld.
- **Provider calls** — Summary requests carry `purpose: 'compaction'`. Their text is never sent to `onEvent`. Wrappers that display output must check the field.
- **Notice** — While a blocking summary is written inside a turn, `onEvent` receives a `system` message that says so. It grows every ten seconds until the work ends. A background preparation sends no system events.
- **Cost** — Summary tokens of a blocking condensation count toward `limits.tokens`. `onModelStart` runs before each request and `onCompaction` reports `{ type: 'usage', usage }` after it. An unreported cost is charged in full. A background `ask` reports its own cost to the host.
- **Stopped turns** — A turn that fails, is denied or is cancelled is archived too, with its tool calls, any text already streamed and a note that gives the reason and the latest results. The next turn can continue from there and read the originals with `context.recall`. Without an archive, the session keeps the stopped turn in its bounded history as a user message and an assistant note with the reason, the streamed text and the committed tool results; a half-received tool call is never recorded as committed. A crash of the host process still loses the current turn, except for what was already condensed.

`CONTEXT_LIMIT` now means the request, instructions and required fragments cannot fit by themselves.

## Transfer Bodies to an agent

`bodyTransfers` is the owner's interface for deciding which Bodies an agent may use. It lists them, saves each choice, applies expiry, issues grants and revokes the previous ones. A client only calls it and shows the result.

```js
import { bodyTransfers } from '@kinyo/harness'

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

Each pair of agent and Body has an independent transfer. LocalBody starts out shared and every other Body starts out closed. A saved choice belongs to the exact destination, so a name reused for another host grants nothing. Pass `undefined` as the name for Friday Harness. Hosts can set `enabled: false` or `exec: false`, and no transfer overrides them. Set `FRIDAY_BODY_EXEC=1` in `env` to offer a terminal on the other Bodies. Never let a model reach `transfer`.

With LocalBody alone the tools keep their usual arguments. Otherwise every file and terminal tool takes a required `body` name, and each call follows the relationship of the Body it names. `combineBodyGrants` builds the same kind of set from grants you issue yourself. The model sees names and a general description, never an address.

SSH, Docker and remote workers connect on first use. An unreachable one fails that call and the turn continues. A broken connection is replaced on the next call, which can start with an empty workspace. Files in those containers last until the conversation changes, the transfer changes or the connection is released.

## Verify the distribution

`pnpm pack:npm` installs the built archive offline into a temporary directory and compiles a strict TypeScript consumer against its public exports. That consumer exercises an approved memory write, a refreshed index, a later read and the legacy compatible configuration using synthetic responses. No model credentials are needed.

## Grant access to a Body

An agent can run with no execution environment. Set `bodyAccess: null` to disable Body tools explicitly while retaining separately granted plugins. To provide a workspace, the trusted host chooses an adapter, binds its owner and issues a handle for the caller. Never let the model or a client choose the owner, principal or review policy.

| Relationship | Default approval           | Requirement                                    |
| ------------ | -------------------------- | ---------------------------------------------- |
| `private`    | Automatic inside the grant | The principal owns the Body                    |
| `shared`     | Review sensitive actions   | Each principal gets a separate grant           |
| `borrowed`   | Review each action         | Set a future `expiresAt` in epoch milliseconds |

```js
import { createBodyAuthority, createFridaySession } from '@kinyo/harness'
import { LocalBody } from '@kinyo/harness/body'

export async function readProject(provider, root, message) {
  const owner = {
    tenant: 'local',
    workspace: 'project',
    principal: 'user',
    session: crypto.randomUUID(),
  }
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

The owner may set `approval` to `automatic`, `sensitive` or `always`. The session denies review requests without a callback. Restrict files to a relative subtree with `directory`. Paths stay relative to the workspace root. A subtree grant cannot include `sandbox.exec`. A local command runs on the host and can leave the workspace. Use Docker for isolation. Body tools are `fs.read` (optional `offset`/`limit`), `fs.write`, `fs.edit` (optional `replace_all`), `fs.apply_patch`, `fs.grep`, `fs.glob`, `fs.list` and optional `sandbox.exec` (optional `cwd`). Read/search tools are read-only; write, edit, patch and exec keep write approval.

### Consent by the Body owner

Pass `verify` when the Body belongs to someone else. Each action that needs review then requires the owner's signature. A `true` from the session callback is not enough.

```js
import { createBodyAuthority, ownerReview } from '@kinyo/harness'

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

A failed call can still produce a useful turn. Friday records an observation for an authorized tool with invalid fields, an unsuccessful read, or a write that failed. The next request includes the original call ID and a tool result such as `{"ok":false,"error":{"code":"NOT_FOUND","message":"No matching item was found. Check the reference or use a different source."}}`. The model can correct the request, use another authorized tool or answer with the available evidence. Every additional inference consumes the existing step and token budgets.

Import `ToolFailure` from the SDK and throw `new ToolFailure('CONFLICT')` only when the adapter can guarantee that no change took place. A Body can instead emit a failed event with `outcome: 'not_applied'`. Other supported codes are `INVALID_ARGUMENTS`, `INVALID_PATH`, `NOT_FOUND`, `UNAVAILABLE`, `OUTCOME_UNKNOWN` and `TOOL_FAILED`. The runtime uses fixed messages to keep exception text and stack traces out of model input. Ordinary string results retain their original content.

Failed observations carry `failed: true` in history and pass a third argument of `true` to `onToolResult`. Store that flag separately from tool output. A file can contain arbitrary JSON. Only a cancelled run, a denied action or a revoked grant still stops automatic execution.

## Reasoning effort

A trusted host can set `reasoningEffort: () => 'high'` on a session. The callback can return `low`, `medium`, `high` or `undefined`. Injected providers receive the value on `ChatInput.reasoningEffort`. Compatible requests carry `reasoning_effort` only when a value is supplied. This request does not guarantee that the model will honor it. The default CLI supplies no value.

For HTTP 400 or 422 explicitly reporting an unsupported effort parameter, the adapter omits the field and resubmits once under the same deadline. That adapter instance omits the field on future requests. The fallback does not change prompts, output limits, permissions or tools.

## A ChatGPT plan as a model provider

Pass `openAIChatGPT({ model, accessToken })` to `createFriday({ provider })` to use a local host's authorized ChatGPT plan. Resolve the model from the authorized connection. Keep the token supplier in the trusted host and provide a separate supplier for each selected account.

The adapter uses the official streaming Responses endpoint with storage disabled and supplies Friday's conversation context on each request. It translates function calls into Friday actions for normal tool authorization and execution. It accepts completion only after the terminal response event and reports actual input and output usage. OpenAI's plan preview does not accept a server-side output token cap. Bound the number of requests at the host and treat oversized completions as stopped turns.

`chatGPTAuthorization` provides the official public-client sign-in exchange, refresh and model discovery primitives for a trusted local host. The host owns the loopback listener, account storage, selection, revocation experience and per-user budget. See [Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart) and the [preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
