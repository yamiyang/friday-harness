// Wait for an answer from outside, such as a reviewer. It is undefined once the signal aborts.
export async function unless<T>(signal: AbortSignal, answer: T | Promise<T>) {
  if (signal.aborted) return undefined
  let stop!: () => void
  const stopped = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([stopped, answer])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

// Bound the wait even when an extension ignores cancellation. Its work may
// still finish later, so the caller owns late disposal and write receipts.
export async function bounded<T>(
  ms: number,
  parent: AbortSignal | undefined,
  action: (signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
  parent?.throwIfAborted()
  const timer = new AbortController()
  const signal = parent ? AbortSignal.any([parent, timer.signal]) : timer.signal
  let abort!: () => void
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  const timeout = setTimeout(() => timer.abort(), ms)
  try {
    async function invoke() {
      return action(signal)
    }
    return await Promise.race([interrupted, invoke()])
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}
