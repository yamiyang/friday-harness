# A2A protocol

[Handbook](README.md) / A2A protocol

`@kinyo/harness/a2a` lets a Friday host serve and call agents that speak [A2A 1.0](https://a2a-protocol.org). The package has no runtime dependencies and never opens a connection. The host supplies the network, the credentials and the task store.

## Scope

| Area                                                | Status                               |
| --------------------------------------------------- | ------------------------------------ |
| JSON-RPC 2.0 with Server-Sent Events                | Supported                            |
| Send, stream, get, list, cancel and subscribe       | Supported                            |
| Public Agent Card at `/.well-known/agent-card.json` | Supported                            |
| Push notifications and the extended card            | Refused with the protocol error      |
| Protocol 0.3, including an empty `A2A-Version`      | Refused with `VERSION_NOT_SUPPORTED` |
| gRPC, HTTP+JSON and signed cards                    | Not implemented                      |

Friday defaults to a Task. A host can opt into a direct unary Message with `createRpc(tasks, { direct: request => ... })`. Only a completed reply with a status message and no artifacts qualifies. The task store still owns redelivery. Streaming continues to use task events. GetTask accepts the protobuf spelling `history_length` on input and rejects ambiguous duplicate spellings.

## Serve an agent

```js
import { createHttpServer, createRpc, createTasks, memoryTasks } from '@kinyo/harness/a2a'

export function serve(card, verifyToken, run) {
  const tasks = createTasks({
    store: memoryTasks(),
    inputModes: card.defaultInputModes,
    async *executor({ principal, message, signal }) {
      yield { state: 'TASK_STATE_WORKING' }
      const text = await run(principal, message.parts, signal)
      yield { artifact: { artifactId: 'reply', parts: [{ text }] } }
      yield { state: 'TASK_STATE_COMPLETED' }
    },
  })
  const handle = createHttpServer({
    rpc: createRpc(tasks),
    card,
    authenticate: (request) => verifyToken(request.headers.get('authorization')),
  })
  return { handle, tasks }
}
```

`handle` maps a standard `Request` to a `Response`. `createRpc` has no HTTP dependency. Another transport, such as an encrypted relay, passes the request text with an authenticated principal and carries the returned text or stream.

The principal comes only from the transport. A task that belongs to another principal looks the same as a missing task. Unexpected errors reach the peer as `INTERNAL_ERROR` without their text.

## Task rules

- An equal message with the same `messageId` returns the existing task. A reused ID with other content or context counts as a new message.
- A run that ends without a final state fails the task. An executor that cannot tell whether a write took effect yields `{ state: 'TASK_STATE_WORKING', detached: true }`. The task then stays open until the host calls `tasks.publish` with the verified outcome. Cancellation is refused in the meantime.
- Disconnecting a reader never cancels the task.
- `memoryTasks` loses its content on restart. Implement `TaskStore` for durable tasks.

## Call an agent

```js
import { createClient, discover, httpTransport } from '@kinyo/harness/a2a'

export async function ask(origin, send, token, text) {
  const { url, tenant } = await discover(origin, { send })
  const headers = { authorization: 'Bearer ' + token }
  const client = createClient(httpTransport({ url, send, headers }), tenant)
  const parts = [{ text }]
  return client.send({ message: { messageId: crypto.randomUUID(), role: 'ROLE_USER', parts } })
}
```

`send` has the signature of `fetch` for one `Request`. It is the place to enforce proxy rules and to block private addresses. When one host serves several agents, pass the path of one agent and `discover` reads the card below it. Compare the discovered `url` with the origin that issued a credential before sending it. Redirects are refused. Peer error text is dropped because it is untrusted input. `stream` fails with `STREAM_INTERRUPTED` when a connection ends early. Call `subscribe` or `get` to continue.

## Conformance

Run the official [TCK](https://github.com/a2aproject/a2a-tck) after `pnpm build`.

```sh
node tests/tck-agent.mjs 9999
./run_tck.py --sut-host http://127.0.0.1:9999 --transport jsonrpc
```

The TCK is not part of `pnpm test`. See the [verification record](verification.md#a2a-conformance) for the last result and its known failures.

For the reverse direction, run the TCK's scripted Python agent on loopback and use `node tests/tck-client.mjs PORT`. The probe checks discovery, artifact retrieval, history and streaming. Add `--direct` only for peers that support the TCK direct-message scenario.
