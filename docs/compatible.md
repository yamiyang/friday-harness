# Connect a model to Friday

[Handbook](README.md) / Phase 2

The async SDK sends Chat Completions requests to a gateway you configure. The gateway can see your prompt and any tool observations returned to it. The default Mock Body operates on virtual data inside one instance. The default configuration exposes no real file, shell, MCP server, or host environment. See [Body Protocol](body.md) for adapter injection and the optional system prompt.

## Run the example

Install the [pinned toolchain](../README.md#quick-start). Set the URL and model to values supplied by your gateway. The example needs a model with function calling. Requests may incur charges.

```bash
export FRIDAY_BASE_URL='https://gateway.example/v1'
export FRIDAY_MODEL='your-model-id'
read -rs -p 'Gateway API key> ' FRIDAY_API_KEY
export FRIDAY_API_KEY
pnpm example:compatible
unset FRIDAY_API_KEY
```

The [example](../examples/compatible.mjs) grants only `fs.read` and sets a three-step limit. The expected answer is `1.0.1` if the model follows the instruction. For streaming, set `FRIDAY_STREAM=1`. For a gateway that requires the older token field, set `FRIDAY_TOKEN_PARAMETER=max_tokens`. Without credentials, use `pnpm demo` after building.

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
  files: { VERSION: '1.0.1' },
  onEvent(event) {
    if (event.type === 'text.delta') process.stdout.write(event.text)
  },
})

const state = await agent.run('Read VERSION using fs_read.')
if (state.status === 'failed') console.error(state.output)
```

Omit `grants` for a text-only request. Only grant `fs.read`, `fs.write`, `env.read`, or `test.run` when needed. The last tool returns a simulated result. Pass synthetic values through `files` and `env`. Never copy the host environment into `env`.

| Setting | Contract |
| --- | --- |
| `baseURL` | API root. Friday preserves the path, trims trailing slashes and appends `/chat/completions`. Include `/v1` only if required. Credentials in the URL, queries, fragments and redirects are rejected. |
| `apiKey` | Required bearer token. Pass through trusted server configuration. It stays out of the manifest and events. |
| `model` | Required gateway model ID. The manifest records it and a digest of the configured base URL. |
| `stream` | Defaults to false. Streaming requests include `stream_options.include_usage`. The gateway must support SSE and terminate with `[DONE]`. |
| `tokenParameter` | Defaults to `max_completion_tokens`. Also accepts `max_tokens`. |
| `timeoutMs` | Per attempt, including body reads. Defaults to 60,000 ms. |
| `allowInsecureHTTP` | HTTP is allowed on localhost, 127.0.0.1 and ::1. Enabling this flag also permits plain HTTP elsewhere and exposes credentials in transit. |
| `transport` | Optional trusted replacement for Node fetch. It receives the authorization header. Tests inject synthetic responses. |

For hosted deployments, select the endpoint and its key together from trusted configuration. Restrict outbound destinations separately. Do not accept arbitrary URLs or transports from a request. Treat the run log as sensitive because it stores user input, model decisions, and tool observations.

## Approvals and events

The kernel checks the tool name, exact argument fields and string values before dispatch. A virtual write also requires approval. When `state.approval` exists, present the complete action to the authorized reviewer. After their decision, call one of the following with the unchanged action.

```js
const id = 'tool-' + state.step
const next = authorizedReviewerApproved
  ? await agent.approve(id, state.approval)
  : await agent.deny(id, state.approval)
```

Wait for the active call to return before approving, denying or resuming. A concurrent command fails with `BUSY`. A grant can be withdrawn with `agent.revoke('fs.write')`. Use `agent.cancel()` to abort an in-flight request and discard its late result. Pausing stops dispatch at a step boundary.

- `onEvent` observes tentative text, tool argument fragments, usage, and provider results. Never execute fragments. A malformed or incomplete response can still fail.
- `agent.subscribe` observes committed run events. `agent.events()` returns their history. `agent.replay()` reconstructs state without another provider call.
- `agent.body` returns a copy of the call trace and the current virtual revision. The async SDK keeps all state in memory.

## Compatibility and limits

Friday supports one choice and one function call per step. The adapter maps `fs.read` to `fs_read`, disables parallel calls and correlates the next tool message with the provider's ID. Ambiguous calls, truncated output, and incomplete streams fail closed. The Responses API and vendor-specific extensions are outside this adapter.

Default limits are 20 steps, 32,768 output tokens, 2,048 reserved per decision, and zero retries. The context estimator uses 65,536 UTF-16 code units by default. Reported prompt tokens are telemetry. Missing usage consumes the full output reservation. These limits do not estimate a provider bill.

Set `limits.retries` to allow bounded retries of transport failures before a response, HTTP 408, 429 and server errors. A lost response can still have been billed. Authentication failures, timeouts and malformed streams stop the run. Error codes omit upstream bodies and exception details.

Protocol references include the [Chat Completions request](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) and [function calling guide](https://developers.openai.com/api/docs/guides/function-calling).
