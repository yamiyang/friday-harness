import type { StreamResponse } from './model.js'

export interface Feed extends AsyncIterableIterator<StreamResponse> {
  push(event: StreamResponse): void
  /** Deliver everything already queued, then end or fail. */
  close(error?: unknown): void
}
// One ordered buffer per listener. A slow or closed listener never delays the task.
export function feed(first: StreamResponse, release: (feed: Feed) => void): Feed {
  const buffer = [first]
  let ended = false
  let failure: { error: unknown } | undefined
  let wake = () => {}
  const self: Feed = {
    push(event) {
      buffer.push(event)
      wake()
    },
    close(error) {
      ended = true
      if (error !== undefined) failure = { error }
      release(self)
      wake()
    },
    async next() {
      while (true) {
        const value = buffer.shift()
        if (value) return { done: false, value }
        if (failure) throw failure.error
        if (ended) return { done: true, value: undefined }
        await new Promise<void>((resolve) => (wake = resolve))
      }
    },
    async return() {
      buffer.length = 0
      self.close()
      return { done: true, value: undefined }
    },
    [Symbol.asyncIterator]: () => self,
  }
  return self
}
