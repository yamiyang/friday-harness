import type { ModelEvent } from '@friday/protocol'

// Some wrappers resolve cancellation only once their upstream socket closes.
// Start cleanup immediately, without blocking a terminal result on that socket.
export function release(stream: { cancel(): Promise<void> }) {
  void stream.cancel().catch(() => {})
}

// An injected transport can ignore the signal, even before headers arrive.
export function headers(task: Promise<Response>, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    task
      .then((response) => {
        if (signal.aborted && response.body) release(response.body)
        resolve(response)
      }, reject)
      .finally(() => signal.removeEventListener('abort', abort))
  })
}

export async function* frames<Frame>(
  response: Response,
  signal: AbortSignal,
  allowTextStop: boolean,
  textStopped: () => boolean,
): AsyncGenerator<Frame> {
  if (!response.body) throw Error()
  const sse = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  // Decode bytes before splitting records. A network read can end inside a UTF-8 character.
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => release(reader)
  signal.addEventListener('abort', cancel, { once: true })
  let grace: ReturnType<typeof setTimeout> | undefined
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      buffer += decoder.decode(value, { stream: !done })
      if (!sse) {
        if (!done) continue
        yield JSON.parse(buffer) as Frame
        return
      }
      if (done) {
        if (allowTextStop && textStopped() && /^(?:data:[ \t]*\[DONE\])?\s*$/.test(buffer)) return
        throw Error()
      }
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop()!
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((s) => s.startsWith('data:'))
          .map((s) => s.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        if (data.trim() === '[DONE]') return
        yield JSON.parse(data) as Frame
      }
      // A few proxies write the full sentinel line without the second newline.
      if (textStopped() && /^data:[ \t]*\[DONE\][ \t]*\r?\n$/.test(buffer)) return
      // Give the optional usage event a chance to arrive. A tool request must
      // always receive an explicit terminator, even in compatibility mode.
      if (allowTextStop && !grace && textStopped()) grace = setTimeout(cancel, 1000)
    }
  } finally {
    clearTimeout(grace)
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

export function validTokens(n: number) {
  return Number.isSafeInteger(n) && n >= 0
}
export function fault(code: string, retryable = false): ModelEvent {
  return { type: 'error', code, retryable }
}
