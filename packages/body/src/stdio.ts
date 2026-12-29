import { startSession } from './host.js'

export async function* frames(input: AsyncIterable<Uint8Array>) {
  let pending: Buffer = Buffer.alloc(0)
  for await (const chunk of input) {
    pending = Buffer.concat([pending, chunk])
    let i: number
    while ((i = pending.indexOf(10)) !== -1) {
      if (i > 196608) throw Error('BAD_FRAME')
      yield JSON.parse(pending.subarray(0, i).toString())
      pending = pending.subarray(i + 1)
    }
    if (pending.length > 196608) throw Error('BAD_FRAME')
  }
  if (pending.length) throw Error('BAD_FRAME')
}

// This entry point is attached exclusively to the authenticated SSH channel.
export async function serveStdio(
  input: AsyncIterable<Uint8Array>,
  output: { write(line: string): unknown },
) {
  let session: Awaited<ReturnType<typeof startSession>> | undefined
  try {
    for await (const frame of frames(input)) {
      if (!session) {
        if (frame.version !== 1 || typeof frame.exec !== 'boolean') throw Error('BAD_FRAME')
        session = await startSession(frame)
        continue
      }
      const { seq, request } = frame
      let reply
      try {
        reply = { seq, value: session.dispatch(request) }
      } catch {
        reply = { seq, error: 'DENIED' }
      }
      output.write(JSON.stringify(reply) + '\n')
    }
  } finally {
    await session?.close()
  }
}
