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
