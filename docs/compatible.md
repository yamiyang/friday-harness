# Connect a model to Friday

[Handbook](README.md) / Phase 2

The async SDK sends Chat Completions requests to a gateway you configure. The gateway can see your prompt and any tool observations returned to it. The SDK defaults to text only. Giving a personal session file grants binds [LocalBody](local-body.md) to the selected project unless you supply an adapter. See [Body Protocol](body.md) for adapter injection and the optional system prompt.

## Run the example

Install the [pinned toolchain](../README.md#quick-start). Set the URL and model to values supplied by your gateway. The example sends a text-only request. Requests may incur charges.

```bash
export FRIDAY_BASE_URL='https://gateway.example/v1'
export FRIDAY_MODEL='your-model-id'
read -rs -p 'Gateway API key> ' FRIDAY_API_KEY
export FRIDAY_API_KEY
pnpm example:compatible
unset FRIDAY_API_KEY
```

The [example](../examples/compatible.mjs) requests a short explanation with a three-step limit and no file or command grants. For streaming, set `FRIDAY_STREAM=1`. For a gateway that requires the older token field, set `FRIDAY_TOKEN_PARAMETER=max_tokens`. Without credentials, use `pnpm demo` after building.

## Embed the SDK

After `pnpm build`, run an ES module from the workspace root. Create one instance per task. This package is local to the workspace.

```js
import { createFriday } from '@friday/agent'

const agent = createFriday({
  baseURL: process.env.FRIDAY_BASE_URL,
  apiKey: process.env.FRIDAY_API_KEY,
  model: process.env.FRIDAY_MODEL,
  stream: true,
  grants: ['fs.read'],
  root: '.',
  onEvent(event) {
    if (event.type === 'text.delta') process.stdout.write(event.text)
  },
})

const state = await agent.run('Read README.md using fs_read and summarize the setup instructions.')
if (state.status === 'failed') console.error(state.output)
```

Omit `grants` for a text-only request. Grant `fs.read` only for a trusted project whose files may be sent to the model. Grant `fs.write` only with a reviewer. Use a separate isolated Body per tenant for hosted services.

| Setting | Contract |
| --- | --- |
| `baseURL` | API root. Friday preserves the path, trims trailing slashes and appends `/chat/completions`. Include `/v1` only if required. Credentials in the URL, queries, fragments and redirects are rejected. |
| `apiKey` | Required bearer token. Pass through trusted server configuration. It stays out of the manifest and events. |
| `model` | Required gateway model ID. The manifest records it and a digest of the configured base URL. |
| `stream` | Defaults to false. Streaming requests include `stream_options.include_usage`. By default the gateway must support SSE and terminate with `[DONE]`. |
| `allowTextStop` | SDK option, disabled by default. For plain text with an explicit `finish_reason` of `stop`, accept a clean end of stream without `[DONE]`. If the socket stays open, wait up to one second for usage and a terminal event. Missing usage costs the reserved amount. Tool calls still require a complete `[DONE]` event. |
| `tokenParameter` | Defaults to `max_completion_tokens`. Also accepts `max_tokens`. |
| `timeoutMs` | One deadline across all attempts, including body reads. Defaults to 60,000 ms. The adapter enforces the deadline even when the transport ignores cancellation. A stalled transport cleanup cannot block a completed result. |
| `retryRejected` | Opt in to retries on HTTP 429 and 503 before output starts. Up to three requests share the same deadline, including any retry without reasoning effort. Backoff is 100 ms after attempt one and 200 ms after attempt two. A disconnect, timeout or partial stream never triggers automatic replay. |
| `allowInsecureHTTP` | HTTP is allowed on localhost, 127.0.0.1 and ::1. Enabling this flag also permits plain HTTP elsewhere and exposes credentials in transit. |
| `transport` | Optional trusted replacement for Node fetch. It receives the authorization header. Tests inject synthetic responses. |

For hosted deployments, select the endpoint and its key together from trusted configuration. Restrict outbound destinations separately. Do not accept arbitrary URLs or transports from a request. Treat the run log as sensitive because it stores user input, model decisions, and tool observations.

## Approvals and events

The kernel checks the tool name, exact argument fields and string values before dispatch. A file write also requires approval. When `state.approval` exists, present the complete action to the authorized reviewer. After their decision, call one of the following with the unchanged action.

```js
const id = 'tool-' + state.step
const next = authorizedReviewerApproved
  ? await agent.approve(id, state.approval)
  : await agent.deny(id, state.approval)
```

Wait for the active call to return before approving, denying or resuming. A concurrent command fails with `BUSY`. A grant can be withdrawn with `agent.revoke('fs.write')`. Use `agent.cancel()` to abort an in-flight request and discard its late result. Pausing stops dispatch at a step boundary.

- `onModelStart` signals each new model request.
- `onEvent` observes tentative text, optional `reasoning.delta` events, tool argument fragments, usage, and provider results. Never execute fragments. A malformed or incomplete response can still fail.
- `onToolResult(action, result)` receives a detached action and the raw committed string before the next model step. This includes verified recovery. Denied, cancelled, revoked and unverified operations do not produce display results. Observer failures cannot roll back a tool. Treat the payload as sensitive and untrusted.
- `agent.subscribe` observes committed run events. `agent.events()` returns their history. `agent.replay()` reconstructs state without another provider call.
- `agent.body` returns a copy of the call trace and an optional adapter revision. The SDK journal lives in memory. Approved local changes persist on disk.

## Compatibility and limits

Friday supports one choice and one function call per step. The adapter maps `fs.read` to `fs_read`, disables parallel calls and correlates the next tool message with the provider's ID. Ambiguous calls, truncated output, and incomplete streams fail closed. This adapter targets Chat Completions. It does not use the Responses API.

When present, a nonempty string in `delta.reasoning_content` or `message.reasoning_content` produces a display event of the form `{ type: 'reasoning.delta', text }`. A string in `reasoning` is the fallback. The adapter ignores unsupported shapes and uses at most one field per frame. These events do not count as an answer. They are transient and do not change the journal, usage, history or subsequent messages. Gateways that require these fields to be sent back for tool continuation may be incompatible.

Default limits have no step, total output-token or model-response retry cap (`Number.MAX_SAFE_INTEGER`), 2,048 reserved per decision, zero tool retries, and two timeout retries (`limits.timeoutRetries = 2`). A malformed reply is retried without stopping the turn. A model request timeout (`timeout`, `http_408` or `http_504`) or a pre-response transport failure (`transport_error`) starts a new provider request with a fresh per-request deadline, up to two retries by default; the existing `limits.timeoutRetries` setting covers both. Cancellation and the total turn timeout still stop the turn, and `http_429` and other errors keep their existing retry behavior. A failed request is never replayed as a tool call, and committed tool results stay untouched. A timed-out attempt never commits partial text or a partial tool call; its retried request starts clean. Streaming hosts may already have displayed text from the timed-out attempt. A host can set finite `limits.steps`, `limits.tokens`, `limits.responseRetries` or `limits.timeoutRetries` to cap them. Step exhaustion fails with `step_limit_reached`; token exhaustion fails with `budget_exhausted`. The context estimator uses 65,536 UTF-16 code units by default. Reported prompt tokens are telemetry. Missing usage consumes the full output reservation. These limits do not estimate a provider bill.

Set `limits.retries` to allow bounded retries of other retryable model errors such as HTTP 429 and server errors. Request timeouts and pre-response transport failures use `limits.timeoutRetries` instead. A lost response can still have been billed. Authentication failures stop the run; malformed replies or streams follow `limits.responseRetries`. Error codes omit upstream bodies and exception details.

Protocol references include the [Chat Completions request](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) and [function calling guide](https://developers.openai.com/api/docs/guides/function-calling).
